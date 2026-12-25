// Privileged local CLI for the owner. Never attach these operations to a public
// HTTP endpoint, bot command or the unprivileged draft/monitor workers.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db } from './db.js';
import { supportResponseReport } from './support-metrics.js';
import { supportPurchase } from './feedback.js';
import { fulfillmentCases, fulfillmentSummary } from './family-fulfillment.js';
import { supportQueue, supportCard, supportNetwork, assignSupportCase, confirmSupportResult,
  botSupportIdentity, personalSupportIdentity, siteSupportIdentity, reviewSupportReply,
  sendApprovedSupportReply, reconcileSupportReply, supportSummary } from './support-desk.js';

function network() {
  try {
    const file = path.join(path.dirname(config.databasePath),'operator-route-state.json');
    return supportNetwork(JSON.parse(fs.readFileSync(file,'utf8')));
  } catch { return null; }
}

const card = id => supportCard(db,id,{ purchaseFor:supportPurchase, network:network() });
async function operate(input) {
  const { action } = input;
  if(action==='prepare-recovery'){
    const {prepareFamilyRecovery}=await import('./family-checkout.js');
    return prepareFamilyRecovery(input);
  }
  const caseId = input.caseId || (typeof input.number==='string' && /^[0-9A-F]{10}$/.test(input.number)
    ? db.prepare('SELECT id FROM support_cases WHERE number=?').get(input.number)?.id : null);
  if (action === 'report') return supportResponseReport(db,input);
  if (action === 'list') return { health:supportSummary(db), tickets:supportQueue(db,input),
    fulfillment:fulfillmentSummary(db), checks:fulfillmentCases(db,input), network:network() };
  if (action === 'reconcile') return reconcileSupportReply(db,input);
  if (typeof caseId !== 'string') throw Error();
  if (action === 'take') assignSupportCase(db,caseId);
  if (action === 'confirm') confirmSupportResult(db,caseId,input.customerConfirmed);
  if (['view','take','confirm'].includes(action)) return card(caseId);
  if (!['review','approve'].includes(action)) throw Error();
  const current = card(caseId);
  if (!current.assignedTo) throw Error();
  const channel = action==='approve' ? input.approved?.channel : input.channel || current.platform;
  let identity, format, send;
  if (channel === 'site' && current.platform === 'site') identity = siteSupportIdentity;
  else if (channel === 'telegram_profile' && current.platform === 'telegram') {
    identity = personalSupportIdentity(input.verifiedProfile,process.env.SUPPORT_TELEGRAM_BRAND_ID);
  } else {
    if (channel !== current.platform || channel !== config.botPlatform) throw Error();
    const { identifySupportBot, sendSupportReply } = await import('./telegram.js');
    const { backupContact } = await import('./support-chat.js');
    identity = botSupportIdentity(config,await identifySupportBot());
    format = (number,text) => 'Обращение №' + number + '\n\n' + text + backupContact;
    send = sendSupportReply;
  }
  const context = { identity, format, purchaseFor:supportPurchase };
  if (action === 'review') return reviewSupportReply(db,{ ...context,caseId,text:input.text });
  if (input.ownerApproved !== true || input.approved?.caseId !== caseId) throw Error();
  return sendApprovedSupportReply(db,{ ...context,approved:input.approved,send });
}

try {
  const input = JSON.parse(fs.readFileSync(0,'utf8'));
  process.stdout.write(JSON.stringify(await operate(input)) + '\n');
} catch (error) {
  // Avoid echoing raw input, tokens, API errors or a customer profile.
  process.stderr.write((error.status===409 ? 'Сначала сверьте историю и подготовьте новую версию.' :
    'Действие остановлено. Проверьте команду, привязку, права и состояние обращения.') + '\n');
  process.exitCode = 1;
} finally { db.close(); }
