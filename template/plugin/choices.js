export function allowed(packet,item){
  if(item.protected) return ['Untouched']
  const choices=['Untouched','Keep','Ask',...(item.type==='PR'?['Review']:[])]
  if(packet.mode==='simulation'||packet.mode==='decision') choices.push('Close')
  else choices.push('Propose closure')
  return choices
}
export function draft(row,action,policy=''){
  const title=row?.title||'this thread'
  const dir=typeof policy==='string'&&policy.trim()?policy.trim().replace(/\.+$/,''):''
  switch(action){
    case 'Propose closure':
    case 'Close':
      if(row?.example)return 'Thanks for contributing “'+title+'”. We’re keeping the shared button style, so we’re closing this appearance change. Keyboard visibility is a separate concern.'
      return dir
        ?'Thanks for contributing “'+title+'”. We are closing this under our decision: '+dir+'.'
        :'Thanks for contributing “'+title+'”. We are closing this because it falls outside our chosen direction.'
    case 'Review':return 'Thanks for the patch. We are requesting a review to check “'+title+'” against the project requirements before we decide.'
    case 'Ask':return 'Thanks for raising “'+title+'”. We need one more detail before deciding — could you share the intended outcome and a concrete example?'
    default:return ''
  }
}
