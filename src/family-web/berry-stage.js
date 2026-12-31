// The poster is a render of the same Blender scene. No 3D download until user intent.
// Binary v1: little-endian mesh, instance and WebP lengths, indexed position/normal
// pairs (normalized int16), instance matrices, then a 4x4 matcap atlas. Gzip on disk.
(() => {
  const host=document.getElementById('berry-pot');
  if(!host||!window.DecompressionStream||!window.WebGL2RenderingContext||!window.createImageBitmap)return;
  const canvas=document.createElement('canvas'), hint=host.querySelector('span');
  let draw,loading,angle=0,drag,frame;
  const reduce=matchMedia('(prefers-reduced-motion: reduce)');
  function render(){
    frame=0;
    if(draw)draw(angle);
  }
  function turn(value){
    angle=value;
    if(!frame)frame=requestAnimationFrame(render);
  }
  async function load(){
    const gl=canvas.getContext('webgl2',{alpha:true,antialias:true,powerPreference:'low-power'});
    if(!gl)throw Error('WebGL unavailable');
    const res=await fetch('/assets/family-berry/pot-v1.bin',{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(12000)});
    if(!res.ok)throw Error('Model unavailable');
    const bytes=await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const data=new DataView(bytes);
    let at=0;
    const u32=()=>{at+=4;return data.getUint32(at-4,true)};
    const f32=()=>{at+=4;return data.getFloat32(at-4,true)};
    const meshes=u32(),count=u32(),size=u32();
    if(meshes!==16||count!==85||size>200000)throw Error('Unexpected mesh layout');
    const program=gl.createProgram();
    function shader(type,src){
      const obj=gl.createShader(type);
      gl.shaderSource(obj,'#version 300 es\n'+src);gl.compileShader(obj);
      if(!gl.getShaderParameter(obj,gl.COMPILE_STATUS))throw Error('Shader unavailable');
      gl.attachShader(program,obj);gl.deleteShader(obj);
    }
    shader(gl.VERTEX_SHADER,`
      layout(location=0) in vec3 position;
      layout(location=1) in vec3 normal;
      uniform mat4 world;
      uniform float scale;
      uniform mat3 rotation;
      out vec3 n;
      void main(){
        vec3 p=rotation*((world*vec4(position*scale,1.)).xyz-vec3(339.,2.6,0.));
        n=rotation*mat3(world)*normal;
        // The widest rotation reaches 428 scene units.
        gl_Position=vec4(p.xy/440.,-p.z/1200.,1.);
      }`);
    shader(gl.FRAGMENT_SHADER,`
      precision highp float;
      in vec3 n;
      uniform sampler2D atlas;
      uniform vec2 tile;
      out vec4 color;
      void main(){
        vec3 unit=normalize(n);
        vec2 uv=unit.xy*vec2(.48,-.48)+.5;
        color=vec4(texture(atlas,(tile+uv)*.25).rgb,1.);
      }`);
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error('Program unavailable');
    gl.useProgram(program);
    const loc=k=>gl.getUniformLocation(program,k);
    const world=loc('world'),scale=loc('scale'),rotation=loc('rotation'),tile=loc('tile');
    function upload(type,length){
      gl.bindBuffer(type,gl.createBuffer());
      gl.bufferData(type,new Uint8Array(bytes,at,length),gl.STATIC_DRAW);
      at+=length;
    }
    const parts=Array.from({length:meshes},()=>{
      const vertices=u32(),length=u32(),unit=f32(),vao=gl.createVertexArray();
      gl.bindVertexArray(vao);
      upload(gl.ARRAY_BUFFER,vertices*12);
      for(const index of [0,1]){
        gl.enableVertexAttribArray(index);
        gl.vertexAttribPointer(index,3,gl.SHORT,true,12,index*6);
      }
      upload(gl.ELEMENT_ARRAY_BUFFER,length*2);
      return {vao,length,unit};
    });
    const scene=Array.from({length:count},()=>({
      part:parts[u32()],material:u32(),matrix:Float32Array.from({length:16},f32)
    }));
    if(at+size!==bytes.byteLength)throw Error('Incomplete scene');
    const image=await createImageBitmap(new Blob([bytes.slice(at)],{type:'image/webp'}));
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
    image.close();
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.enable(gl.DEPTH_TEST);
    canvas.width=canvas.height=Math.min(1080,Math.ceil(host.clientWidth*1.1*Math.min(devicePixelRatio,2)));
    gl.viewport(0,0,canvas.width,canvas.height);
    return a=>{
      const c=Math.cos(a),s=Math.sin(a);
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix3fv(rotation,false,[c,0,-s,0,1,0,s,0,c]);
      for(const {part,material,matrix} of scene){
        gl.bindVertexArray(part.vao);
        gl.uniformMatrix4fv(world,false,matrix);
        gl.uniform1f(scale,part.unit);
        gl.uniform2f(tile,material%4,Math.floor(material/4));
        gl.drawElements(gl.TRIANGLES,part.length,gl.UNSIGNED_SHORT,0);
      }
    };
  }
  function fallback(){
    draw=null;canvas.remove();host.classList.remove('interactive');hint.hidden=true;
    host.removeAttribute('tabindex');host.removeAttribute('role');host.removeAttribute('aria-label');
  }
  function activate(){
    if(loading)return;
    loading=load().then(fn=>{
      draw=fn;render();host.prepend(canvas);
      host.classList.add('interactive');
    }).catch(fallback);
  }
  canvas.addEventListener('webglcontextlost',fallback);
  host.tabIndex=0;
  host.setAttribute('role','button');
  host.setAttribute('aria-label','Повернуть кастрюлю. Используйте стрелки или перетяните изображение.');
  hint.hidden=false;
  host.addEventListener('keydown',e=>{
    if(!['ArrowLeft','ArrowRight','Enter',' '].includes(e.key))return;
    e.preventDefault();activate();turn(angle+(e.key==='ArrowLeft'?-.25:.25));
  });
  host.addEventListener('pointerdown',e=>{
    if(!e.isPrimary||e.button!==0)return;
    drag={x:e.clientX,angle,id:e.pointerId};
    host.setPointerCapture(e.pointerId);
  });
  host.addEventListener('pointermove',e=>{
    if(drag?.id!==e.pointerId||Math.abs(e.clientX-drag.x)<4)return;
    activate();turn(drag.angle+(e.clientX-drag.x)*.012);
  });
  host.addEventListener('pointerup',e=>{
    if(drag?.id===e.pointerId&&Math.abs(e.clientX-drag.x)<4){
      activate();turn(angle+.32);
    }
    drag=null;
  });
  host.addEventListener('lostpointercapture',()=>{drag=null});
  if(!reduce.matches&&!navigator.connection?.saveData){
    host.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse'&&e.movementX)activate()});
  }
})();
