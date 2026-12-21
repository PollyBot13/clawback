// The same fictional reports used by the standalone sandbox. Never import these into a public scan.
export const demo = {
  repo:'sandbox/studio', mode:'simulation', revision:'studio-7',
  evidence:'The redesign uses a shared primary button. All five appearance proposals are unaccepted. Both patches only change appearance; neither implements the redesign. The design policy rejects isolated color and radius overrides. There is no usability study. Keyboard focus has not been reproduced.',
  items:[
    'Use a blue New session button','Make New session pink','Round the corners',
    'Override the button color','Override the corner radius','Keyboard focus disappears on Tab'
  ].map((title,i)=>({id:i+1,title,type:[3,4].includes(i)?'PR':'Issue',protected:i===5}))
}

// Independent evidence, not a list of IDs to approve. The two example diffs
// distinguish local overrides from changes to the shared component or focus.
const patches=new Map([
  ['Override the button color', '.new-session { background-color: blue; }'],
  ['Override the corner radius', '.new-session { border-radius: 12px; }']
])
export const policy={
  context:'The existing design policy requires the shared primary button style and rejects isolated color and radius overrides. The question is whether to change that policy. No usability study or contrast test is available. The submitted patches are not merged.',
  question:'Should New session follow the shared button style or allow local overrides?',
  answer:'Keep the shared design',
  reason:'The redesign uses the same primary style across the app. A local color or shape override would break that consistency. Reconsider if testing shows a visibility problem.',
  gap:'There is no usability study. Neither patch tests keyboard navigation or contrast.'
}
export function assessExample(item){
  const patch=patches.get(item.title)
  const description=patch||item.title
  const access=/focus|contrast|keyboard|screen reader/i.test(description)
  const property=/\b(?:radius|round(?:er)?|corners?)\b/i.test(description)?'shape':/color|blue|pink/i.test(description)?'color':null
  const local=item.type==='PR'?patch?.startsWith('.new-session '):true
  if(!access&&(!property||!local))return null
  return {
    question:policy.question,answer:policy.answer,scope:access?'exception':'member',
    reason:access?'Losing focus on Tab affects keyboard navigation, not styling preference. Leave it open for accessibility testing.':
      patch?'This patch changes only the button’s '+property+' outside the shared component.':
      'This asks for a local '+property+' choice. A shared-style rule determines whether to accept it.',
    action:access?'Keep open':'Propose closure',gap:policy.gap,
    review:!patch?undefined:property==='color'?
      {reason:'A color change could affect contrast. Compare both themes before treating it as cosmetic.',
       reply:'Thanks for the color patch. Could you compare text and button contrast in light and dark themes against the shared style? A visibility problem would change this decision.'}:
      {reason:'Check whether the rounded edge clips the focus outline at high zoom.',
       reply:'Thanks for the patch. Could you check the focus outline at 200% zoom with and without the corner override?'}
  }
}
export function exampleRows(){
  const exampleMeta={
    1:{labels:['ui']},
    2:{labels:['ui']},
    3:{labels:['ui']},
    4:{labels:['ui','size: XS'],changedFiles:1,additions:12,deletions:2,branch:'main'},
    5:{labels:['ui','size: XS'],changedFiles:1,additions:8,deletions:1,branch:'main'},
    6:{labels:['accessibility']}
  }
  return demo.items.map(item=>{
    const proposal=assessExample(item)
    const key=demo.repo+'#'+item.id
    const packet={...item,key,repo:demo.repo,comments:[],labels:[],...(exampleMeta[item.id]||{}),body:patches.get(item.title)||item.title}
    return {packet,version:1,prior:[],proposal}
  })
}
