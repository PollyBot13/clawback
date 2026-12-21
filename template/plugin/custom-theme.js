// Safe OpenClaw tweakcn.com theme importer & CSS generator (aligned with ui/src/ui/custom-theme.ts).
// Keeps strict CSP default-src 'self' intact by serving generated CSS from /custom-theme.css.
const TWEAKCN_HOSTS=new Set(['tweakcn.com','www.tweakcn.com'])
const THEME_ID_RE=/^[A-Za-z0-9][A-Za-z0-9_-]{3,127}$/
const MAX_BYTES=200_000
const MAX_LEN=240
const FORBIDDEN=['url(','image(','image-set(','-webkit-image-set(','cross-fade(','element(','-moz-element(','paint(','@import','expression(']
const SAFE_KEYWORDS=new Set(['black','white','transparent','currentcolor'])
const SAFE_HEX=/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const SAFE_FN=/^(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\([a-z0-9+\-.,/%\s]+\)$/i
const DEFAULT_BODY='"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, system-ui, sans-serif'
const DEFAULT_MONO='"JetBrains Mono", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace'

export function normalizeTweakcnUrl(raw){
  const text=typeof raw==='string'?raw.trim():''
  if(!text)throw Error('Paste a tweakcn.com theme URL.')
  let candidate=text
  if(candidate.startsWith('/themes/')||candidate.startsWith('/r/themes/'))candidate='https://tweakcn.com'+candidate
  else if(/^(?:www\.)?tweakcn\.com\//i.test(candidate))candidate='https://'+candidate
  else{
    const m=candidate.match(/https?:\/\/(?:www\.)?tweakcn\.com\/[^\s<>"')]+/i)
    if(m)candidate=m[0].replace(/[.,;:]+$/,'')
  }
  let parsed
  try{parsed=new URL(candidate)}catch{throw Error('Paste a full tweakcn.com theme URL.')}
  if(!TWEAKCN_HOSTS.has(parsed.hostname))throw Error('Only tweakcn.com theme links are supported.')
  const segs=parsed.pathname.split('/').filter(Boolean)
  let id=null
  if(segs.length===2&&segs[0]==='themes')id=segs[1]
  else if(segs.length===3&&segs[0]==='r'&&segs[1]==='themes')id=segs[2].replace(/\.json$/i,'')
  else id=parsed.searchParams.get('theme')||parsed.searchParams.get('themeId')||parsed.searchParams.get('id')
  if(!id||!THEME_ID_RE.test(id))throw Error('Unsupported tweakcn link. Expected a theme share URL.')
  return {themeId:id,sourceUrl:'https://tweakcn.com/themes/'+id,fetchUrl:'https://tweakcn.com/r/themes/'+id}
}

function safeCss(value,label){
  const s=typeof value==='string'?value.trim():''
  if(!s||s.length>MAX_LEN)throw Error('Unsupported theme token: '+label)
  const low=s.toLowerCase()
  if(FORBIDDEN.some(p=>low.includes(p))||s.includes('/*')||s.includes('*/')||s.includes('\\')||/[{};<>`\x00-\x1f\x7f]/.test(s)){
    throw Error('Unsupported theme token: '+label)
  }
  return s
}
function safeColor(value,label){
  const s=safeCss(value,label)
  if(SAFE_KEYWORDS.has(s.toLowerCase())||SAFE_HEX.test(s)||SAFE_FN.test(s))return s
  throw Error('Unsupported color token: '+label)
}
function safeFont(value,label){
  const s=safeCss(value,label)
  if(/[()]/.test(s)||!/^[A-Za-z0-9 ,'"._-]+$/.test(s))throw Error('Unsupported font token: '+label)
  return s
}

function mapMode(mode,vars,shared){
  const light=mode==='light'
  const contrast=light?'black':'white'
  const pick=(k,fallback)=>{
    const v=vars?.[k]??shared?.[k]
    if(v!==undefined&&String(v).trim()){
      return (k==='font-sans'||k==='font-mono')?safeFont(v,k):safeColor(v,k)
    }
    if(fallback!==undefined)return (k==='font-sans'||k==='font-mono')?safeFont(fallback,k):safeCss(fallback,k)
    throw Error('Theme is missing required token: '+k)
  }
  const background=pick('background')
  const foreground=pick('foreground')
  const card=pick('card',background)
  const cardFg=pick('card-foreground',foreground)
  const primary=pick('primary')
  const primaryFg=pick('primary-foreground',light?'#ffffff':'#000000')
  const muted=pick('muted',card)
  const mutedFg=pick('muted-foreground',foreground)
  const border=pick('border')
  const input=pick('input',background)
  const ring=pick('ring',primary)
  const destructive=pick('destructive','#ef4444')
  const fontBody=pick('font-sans',DEFAULT_BODY)
  const mono=pick('font-mono',DEFAULT_MONO)
  return {
    bg:background,
    'bg-accent':'color-mix(in srgb, var(--bg) 88%, var(--card) 12%)',
    'bg-elevated':card,
    'bg-hover':'color-mix(in srgb, var(--muted) 22%, var(--card) 78%)',
    'bg-muted':muted,
    card,
    'card-foreground':cardFg,
    panel:card,
    'panel-strong':card,
    chrome:'color-mix(in srgb, var(--bg) 96%, transparent)',
    text:foreground,
    'text-strong':foreground,
    muted:mutedFg,
    'muted-strong':'color-mix(in srgb, var(--muted) 84%, var(--text) 16%)',
    border,
    'border-strong':'color-mix(in srgb, var(--border) 72%, var(--text) 28%)',
    'border-hover':'color-mix(in srgb, var(--border) 55%, var(--text) 45%)',
    input,
    ring,
    accent:primary,
    'accent-hover':`color-mix(in srgb, var(--primary) 84%, ${contrast} 16%)`,
    'accent-subtle':`color-mix(in srgb, var(--primary) ${light?'10':'15'}%, transparent)`,
    'accent-glow':`color-mix(in srgb, var(--primary) ${light?'18':'28'}%, transparent)`,
    primary,
    'primary-foreground':primaryFg,
    danger:destructive,
    'danger-subtle':`color-mix(in srgb, var(--danger) ${light?'9':'14'}%, transparent)`,
    'font-body':fontBody,
    mono
  }
}

export function normalizeTweakcnPayload(payload,resolution){
  const vars=payload?.cssVars
  if(!vars||typeof vars!=='object'||!vars.light||!vars.dark){
    throw Error('tweakcn theme response is missing light/dark tokens.')
  }
  const label=(typeof payload.title==='string'&&payload.title.trim()?payload.title:typeof payload.name==='string'&&payload.name.trim()?payload.name:resolution.themeId).trim().slice(0,80)
  return {
    sourceUrl:resolution.sourceUrl,
    themeId:resolution.themeId,
    label,
    importedAt:new Date().toISOString(),
    light:mapMode('light',vars.light,vars.theme),
    dark:mapMode('dark',vars.dark,vars.theme)
  }
}

export async function importTweakcnTheme(input,fetchImpl=fetch){
  const resolution=normalizeTweakcnUrl(input)
  const res=await fetchImpl(resolution.fetchUrl,{headers:{accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(10000)})
  if(!res.ok)throw Error('tweakcn import failed (HTTP '+res.status+').')
  const text=await res.text()
  if(text.length>MAX_BYTES)throw Error('tweakcn theme payload is too large.')
  let payload
  try{payload=JSON.parse(text)}catch{throw Error('tweakcn returned invalid JSON.')}
  return normalizeTweakcnPayload(payload,resolution)
}

export function buildCustomThemeCss(theme){
  if(!theme?.dark||!theme?.light)return '/* No custom OpenClaw theme imported */\n'
  const render=map=>Object.entries(map).map(([k,v])=>'  --'+k+': '+safeCss(v,k)+';').join('\n')
  return ':root[data-theme="custom"] {\n'+render(theme.dark)+'\n}\n:root[data-theme="custom-light"] {\n'+render(theme.light)+'\n}\n'
}
