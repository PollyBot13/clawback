// OpenClaw theme synchronization matching ui/src/ui/theme.ts + custom tweakcn themes.
const STORAGE_KEY='clawback.openclaw.theme.v1'
const THEMES=new Set(['claw','knot','dash','custom'])
const MODES=new Set(['dark','light','system'])

function prefersLight(){
  return typeof matchMedia==='function'&&matchMedia('(prefers-color-scheme: light)').matches
}

function resolve(theme,mode){
  const resolvedMode=mode==='system'?(prefersLight()?'light':'dark'):mode
  let resolvedTheme=resolvedMode==='light'?'light':'dark'
  if(theme==='knot')resolvedTheme=resolvedMode==='light'?'openknot-light':'openknot'
  else if(theme==='dash')resolvedTheme=resolvedMode==='light'?'dash-light':'dash'
  else if(theme==='custom')resolvedTheme=resolvedMode==='light'?'custom-light':'custom'
  return {resolvedTheme,resolvedMode}
}

function readControlUiSettings(){
  try{
    const raw=localStorage.getItem('openclaw.control.settings.v1')
    if(!raw)return null
    const parsed=JSON.parse(raw)
    if(THEMES.has(parsed?.theme)||MODES.has(parsed?.themeMode)){
      return {
        theme:THEMES.has(parsed.theme)?parsed.theme:'claw',
        mode:MODES.has(parsed.themeMode)?parsed.themeMode:'dark'
      }
    }
  }catch{}
  return null
}

function hasQueryOverride(){
  const params=new URLSearchParams(location.search)
  return THEMES.has(params.get('theme'))||MODES.has(params.get('mode'))
}

export function getThemeSelection(){
  const params=new URLSearchParams(location.search)
  const qTheme=params.get('theme'), qMode=params.get('mode')
  if(THEMES.has(qTheme)||MODES.has(qMode)){
    return {theme:THEMES.has(qTheme)?qTheme:'claw',mode:MODES.has(qMode)?qMode:'dark'}
  }
  try{
    const raw=localStorage.getItem(STORAGE_KEY)
    if(raw){
      const parsed=JSON.parse(raw)
      return {theme:THEMES.has(parsed?.theme)?parsed.theme:'claw',mode:MODES.has(parsed?.mode)?parsed.mode:'dark'}
    }
  }catch{}
  return readControlUiSettings()||{theme:'claw',mode:'dark'}
}

export function reloadCustomThemeCss(){
  const node=document.getElementById('custom-theme-link')
  if(!node)return
  const prefix=['/example/','/practice/'].includes(location.pathname)?location.pathname.slice(0,-1):''
  node.href=prefix+'/custom-theme.css?v='+Date.now()
}

export function applyTheme({theme='claw',mode='dark'}={}){
  const t=THEMES.has(theme)?theme:'claw'
  const m=MODES.has(mode)?mode:'dark'
  const {resolvedTheme,resolvedMode}=resolve(t,m)
  const root=document.documentElement
  root.dataset.theme=resolvedTheme
  root.dataset.themeMode=resolvedMode
  return {theme:t,mode:m,resolvedTheme,resolvedMode}
}

export function setThemeSelection(next){
  const applied=applyTheme(next)
  try{localStorage.setItem(STORAGE_KEY,JSON.stringify({theme:applied.theme,mode:applied.mode}))}catch{}
  return applied
}

export function syncThemeFromServer(settings){
  if(!settings||hasQueryOverride())return
  const theme=settings.theme==='custom'&&!settings.customTheme?'claw':settings.theme
  const mode=settings.themeMode||'dark'
  setThemeSelection({theme,mode})
  if(settings.customTheme)reloadCustomThemeCss()
}

export function initTheme(){
  applyTheme(getThemeSelection())
  if(typeof matchMedia==='function'){
    const media=matchMedia('(prefers-color-scheme: light)')
    media.addEventListener?.('change',()=>{
      const cur=getThemeSelection()
      if(cur.mode==='system')applyTheme(cur)
    })
  }
  window.addEventListener('message',event=>{
    const data=event.data
    if(!data||typeof data!=='object')return
    if(data.type==='openclaw:theme'||data.themeMode||THEMES.has(data.theme)){
      const cur=getThemeSelection()
      applyTheme({
        theme:THEMES.has(data.theme)?data.theme:cur.theme,
        mode:MODES.has(data.themeMode||data.mode)?(data.themeMode||data.mode):cur.mode
      })
    }
  })
}
