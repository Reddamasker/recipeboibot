import { spawn } from 'node:child_process';
import { appendFileSync, readdirSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

// Keep only timings, transport counters and result codes. Never store packet contents.
export function recordRouteEvent(directory, event) {
  try {
    const now = new Date();
    const filename = 'route-evidence-' + now.toISOString().slice(0, 10) + '.jsonl';
    const cutoff = new Date(now.getTime() - 14 * 86400000).toISOString().slice(0, 10);
    appendFileSync(path.join(directory, filename), JSON.stringify({ at: now.toISOString(), ...event }) + '\n');
    for (const name of readdirSync(directory)) {
      const match = /^route-evidence-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name);
      if (match && match[1] < cutoff) unlinkSync(path.join(directory, name));
    }
  } catch (error) {
    console.error('Route evidence write failed:', error.code);
  }
}

// SIO_TCP_INFO, version 0. Read counters before closing the original socket.
const windowsProbe = `
$ErrorActionPreference = 'Stop'
$checks = @()
$routes = @(@{name='system';adapter=$null})
$physical = @([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
  $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -in @('Wireless80211','Ethernet') -and
  @($_.GetIPProperties().GatewayAddresses | Where-Object {$_.Address.AddressFamily -eq 'InterNetwork'}).Count -gt 0
})
if ($physical.Count -eq 1) { $routes += @{name='physical';adapter=$physical[0]} }
foreach ($route in $routes) {
foreach ($port in @(443,8443)) {
  $s = [Net.Sockets.Socket]::new('InterNetwork','Stream','Tcp')
  try {
    $start = [datetime]::UtcNow.ToString('o')
    if ($route.adapter) {
      $props = $route.adapter.GetIPProperties()
      $addr = $props.UnicastAddresses | Where-Object {$_.Address.AddressFamily -eq 'InterNetwork'} | Select-Object -First 1
      $s.SetSocketOption([Net.Sockets.SocketOptionLevel]::IP,[Net.Sockets.SocketOptionName]31,
        [Net.IPAddress]::HostToNetworkOrder([int]$props.GetIPv4Properties().Index))
      $s.Bind([Net.IPEndPoint]::new($addr.Address,0))
    }
    $connection = $s.BeginConnect([Net.IPAddress]::Parse('195.58.34.184'),$port,$null,$null)
    if (!$connection.AsyncWaitHandle.WaitOne(3000)) {throw 'tcp timeout'}
    $s.EndConnect($connection)
    $tls = [Net.Security.SslStream]::new([Net.Sockets.NetworkStream]::new($s))
    $checks += [pscustomobject]@{Route=$route.name; Port=$port; Socket=$s; Tls=$tls; Handshake=$tls.AuthenticateAsClientAsync('dishfinder.ru'); Start=$start}
  } catch { $s.Dispose(); @{start=$start;route=$route.name;port=$port;error=$_.Exception.GetBaseException().GetType().Name} | ConvertTo-Json -Compress }
}
}
Start-Sleep -Seconds 4
foreach ($c in $checks) {
  try {
    $buf = New-Object 'byte[]' 128
    $size = $c.Socket.IOControl([int]0xD8000027,[BitConverter]::GetBytes([int]0),$buf)
    if ($size -lt 84) {throw 'short TCP_INFO'}
    @{start=$c.Start;route=$c.Route;port=$c.Port;tls=$c.Tls.IsAuthenticated;handshakeState=$c.Handshake.Status.ToString();
      sent=[BitConverter]::ToUInt64($buf,48);received=[BitConverter]::ToUInt64($buf,56);
      retransmitted=[BitConverter]::ToUInt32($buf,68);inFlight=[BitConverter]::ToUInt32($buf,28)} | ConvertTo-Json -Compress
  } catch { @{start=$c.Start;route=$c.Route;port=$c.Port;error=$_.Exception.GetBaseException().GetType().Name} | ConvertTo-Json -Compress }
  finally { $c.Socket.Dispose(); $c.Tls.Dispose() }
}`;

function probeWindows() {
  return new Promise(resolve => {
    const proc = spawn(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', windowsProbe], { windowsHide: true, timeout: 20000 });
    let output = '';
    proc.stdout.on('data', chunk => { output += chunk; });
    proc.on('error', error => resolve({ error: error.code }));
    proc.on('close', code => {
      try {
        const samples = output.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
        resolve({ code, samples });
      } catch { resolve({ error: 'invalid probe output', code }); }
    });
  });
}

export async function collectRouteEvidence(directory) {
  const start = new Date().toISOString();
  const server = '195.58.34.184';
  const cmd = 'export LC_ALL=C; peer=${SSH_CONNECTION%% *}; exec timeout 20 tcpdump -p -s 96 -l -nn -tt -i eth0 "host $peer and (tcp port 443 or tcp port 8443)"';
  const proc = spawn(path.join(process.env.SystemRoot, 'System32/OpenSSH/ssh.exe'),
    ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=5', '-i',
      path.join(homedir(), '.ssh/recipeboibot_ed25519'), 'root@' + server, cmd], { windowsHide: true, timeout: 30000 });
  let local, ready = false, buffer = '', stderr = '';
  const flows = new Map();
  proc.stderr.on('data', chunk => {
    stderr = (stderr + chunk).slice(-2000);
    if (!ready && stderr.includes('listening on')) { ready = true; local = probeWindows(); }
  });
  proc.stdout.on('data', chunk => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const m = /^(\d+\.\d+) IP ([\d.]+) > ([\d.]+): Flags \[([^\]]+)\].*length (\d+)/.exec(line);
      if (!m) continue;
      const outgoing = m[2].startsWith(server + '.');
      const port = Number((outgoing ? m[2] : m[3]).split('.').pop());
      const key = port + '/' + (outgoing ? m[3] : m[2]);
      if (!outgoing && m[4] === 'S' && !flows.has(key) && flows.size < 128) {
        flows.set(key, { startEpoch: Number(m[1]), port, inboundPayload: 0, outboundPayload: 0 });
      }
      const flow = flows.get(key);
      if (flow) flow[outgoing ? 'outboundPayload' : 'inboundPayload'] += Number(m[5]);
    }
  });
  const captureCode = await new Promise(resolve => {
    proc.on('error', error => resolve(error.code));
    proc.on('close', resolve);
  });
  const client = await (local ?? probeWindows());
  recordRouteEvent(directory, { kind: 'paired-diagnostic', start, captureReady: ready, captureCode,
    kernelDrops: Number(stderr.match(/(\d+) packets dropped by kernel/)?.[1] ?? -1),
    client, serverFlows: [...flows.values()] });
}
