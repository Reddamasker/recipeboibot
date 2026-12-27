export function parseFamilyStatus(xml){
  // Only the two direct Code children are authoritative. Info/PaymentMethod
  // has its own Code, and text fields can contain markup inside CDATA.
  if(typeof xml!=='string'||xml.length>65536)return null;
  const body=xml.trim().replace(/^<\?xml\s[^?]*\?>\s*/,'');
  const token=/<([A-Za-z_][\w.-]*)(?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*(\/?)>|<\/([A-Za-z_][\w.-]*)\s*>|<!\[CDATA\[([\s\S]*?)\]\]>|([^<]+)/y;
  const stack=[],codes=new Map();
  for(let offset=0;offset<body.length;){
    const part=token.exec(body);
    if(!part)return null; // Reject declarations, entities and incomplete markup.
    offset=token.lastIndex;
    const [,open,empty,close,cdata,text]=part;
    const parent=stack.at(-1);
    if(open){
      if(!parent&&(open!=='OperationStateResponse'||part.index!==0))return null;
      if(stack.length>12||parent?.scalar||parent?.text)return null;
      const section=open==='Result'||open==='State';
      if(section){
        if(stack.length!==1||codes.has(open))return null;
        codes.set(open,null);
      }
      const scalar=parent?.section&&open==='Code';
      if(scalar&&(empty||codes.get(parent.name)!==null))return null;
      if(parent)parent.children=true;
      if(!empty)stack.push({name:open,section,scalar});
    }else if(close){
      if(stack.pop()?.name!==close||parent.scalar&&!parent.text)return null;
    }else if(!parent)return null;
    else if(parent.scalar){
      if(cdata!==undefined||!/^\s*\d{1,5}\s*$/.test(text))return null;
      codes.set(stack.at(-2).name,text.trim());
      parent.text=true;
    }else if(cdata!==undefined||text.trim()){
      if(parent.children||parent.section||stack.length===1)return null;
      parent.text=true;
    }
  }
  if(stack.length)return null;
  if(codes.get('Result')==='3'&&!codes.has('State'))return 'missing';
  if(codes.get('Result')!=='0')return null;
  return ({5:'started',10:'cancelled',20:'hold',50:'processing',60:'returned',80:'review',100:'success'})[codes.get('State')]??null;
}
