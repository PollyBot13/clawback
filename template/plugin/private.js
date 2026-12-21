import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'

const exec=promisify(execFile)
async function read(path){
  try{
    const {stdout}=await exec('gh',['api','--hostname','github.com','--method','GET',path],
      {timeout:14000,maxBuffer:6000000})
    return JSON.parse(stdout)
  }catch{
    throw Error('Private GitHub read failed. Check gh access, the thread number and API limits.')
  }
}
function write(method,path,body){
  return new Promise((resolve,reject)=>{
    const child=spawn('gh',['api','--hostname','github.com','--method',method,'--input','-',path],{stdio:['pipe','pipe','pipe']})
    let out='',err='',done=false
    const timer=setTimeout(()=>{
      if(done)return
      done=true
      child.kill('SIGTERM')
      reject(Error('GitHub sandbox write timed out.'))
    },14000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data',d=>{out+=d})
    child.stderr.on('data',d=>{err+=d})
    child.on('error',e=>{
      if(done)return
      done=true
      clearTimeout(timer)
      reject(Error('GitHub sandbox write failed: '+e.message))
    })
    child.on('close',code=>{
      if(done)return
      done=true
      clearTimeout(timer)
      if(code!==0){
        const msg=err.trim().split('\n')[0]
        return reject(Error('GitHub sandbox write failed'+(msg?': '+msg.slice(0,180):'.')))
      }
      try{resolve(JSON.parse(out))}
      catch{reject(Error('GitHub sandbox write returned invalid JSON.'))}
    })
    child.stdin.end(JSON.stringify(body))
  })
}

function isAllowedSearch(params,repoLower){
  const q=(params.get('q')||'').trim()
  const low=q.toLowerCase()
  const openPrefix='repo:'+repoLower+' is:open'
  const mergedPrefix='repo:'+repoLower+' is:pr is:merged'
  const matchedPrefix=low.startsWith(openPrefix)?openPrefix:low.startsWith(mergedPrefix)?mergedPrefix:''
  if(!matchedPrefix||q.length>220)return false
  const rest=q.slice(matchedPrefix.length)
  if(rest&&!/^\s/.test(rest))return false
  if(/\b(?:repo|org|user|owner|author|assignee|state):/i.test(rest))return false
  if(matchedPrefix===openPrefix&&/\bis:closed\b/i.test(rest))return false
  if(/[\r\n\0]/.test(rest))return false
  const keys=[...params.keys()]
  if(!keys.includes('q')||keys.some(k=>!['q','sort','order','per_page','page'].includes(k)))return false
  const sort=params.get('sort')
  if(sort!==null&&!/^(created|updated)$/.test(sort))return false
  const order=params.get('order')
  if(order!==null&&!/^(asc|desc)$/.test(order))return false
  const per=params.get('per_page')
  if(per!==null&&(!/^\d+$/.test(per)||Number(per)<1||Number(per)>30))return false
  const page=params.get('page')
  if(page!==null&&(!/^[1-9]\d*$/.test(page)||Number(page)>50))return false
  return true
}

const allowedRepoReadRel=/^(issues\/\d+(\/(comments\?per_page=100&page=\d+|timeline\?per_page=100(&page=[1-9]\d*)?))?|pulls\/\d+(\/files\?per_page=100)?|compare\/[\w.-]+\.\.\.[a-f0-9]{40})$/

// The operator pins one repository at launch. No shell, browser credentials,
// arbitrary API endpoint, or user-supplied GitHub search expression.
export async function privateReader(repo,api=read){
  if(!/^[-\w]+\/[\w][\w.-]*$/.test(repo))throw Error('Set one private owner/repository.')
  const root='repos/'+repo
  const meta=await api(root)
  if(!meta.private||meta.full_name!==repo)throw Error('Expected the exact private repository configured at launch.')
  return async path=>{
    if(path.startsWith('search/issues?')){
      const params=new URLSearchParams(path.slice(path.indexOf('?')+1))
      if(isAllowedSearch(params,repo.toLowerCase())){
        const result=await api('search/issues?'+params)
        if(Array.isArray(result.items)&&result.items.every(i=>i.repository_url==='https://api.github.com/'+root))return result
      }
    }else if(path===root||path===root+'/commits/'+encodeURIComponent(meta.default_branch)||
        path.startsWith(root+'/')&&allowedRepoReadRel.test(path.slice(root.length+1))){
      return api(path)
    }
    throw Error('This desk only reads the configured private repository.')
  }
}

// Normalize "owner/repo" or "https://github.com/owner/repo" and verify live GitHub write access.
export function normalizeRepoRef(raw){
  const text=typeof raw==='string'?raw.trim():''
  if(!text)throw Error('Enter a GitHub repository (owner/repo or GitHub URL).')
  const urlMatch=text.match(/^https?:\/\/(?:www\.)?github\.com\/([-\w]+\/[\w][\w.-]*?)(?:\.git)?(?:\/.*)?$/i)
  const repo=(urlMatch?urlMatch[1]:text).replace(/\.git$/i,'')
  if(!/^[-\w]+\/[\w][\w.-]*$/.test(repo))throw Error('Invalid repository address. Use owner/repo or https://github.com/owner/repo.')
  return repo
}

export async function verifyRepoAccess(raw,api=read){
  const repo=normalizeRepoRef(raw)
  let meta
  try{
    meta=await api('repos/'+repo)
  }catch{
    throw Error('Could not access '+repo+' via gh. Check the repository address and your GitHub authentication (gh auth status).')
  }
  if(!meta||typeof meta.full_name!=='string'||meta.full_name.toLowerCase()!==repo.toLowerCase()){
    throw Error('Repository '+repo+' was not found on GitHub.')
  }
  const canWrite=Boolean(meta.permissions?.push||meta.permissions?.maintain||meta.permissions?.admin)
  return {
    repo:meta.full_name,
    private:!!meta.private,
    defaultBranch:meta.default_branch||'main',
    access:canWrite?'write':'read-only',
    permissions:{push:canWrite,maintain:!!meta.permissions?.maintain,admin:!!meta.permissions?.admin},
    checkedAt:new Date().toISOString()
  }
}

// Guarded writer strictly bound to one verified repository with confirmed write access.
// Never allows arbitrary endpoints, merges or pushes.
export async function privateWriter(repo,{readApi=read,writeApi=write,allowPublic=false}={}){
  if(!/^[-\w]+\/[\w][\w.-]*$/.test(repo))throw Error('Set one owner/repository.')
  const root='repos/'+repo
  const meta=await readApi(root)
  const validPrivate=allowPublic||Boolean(meta.private)
  const canWrite=Boolean(meta.permissions?.push||meta.permissions?.maintain||meta.permissions?.admin)
  if(!validPrivate||meta.full_name.toLowerCase()!==repo.toLowerCase()||!canWrite){
    throw Error(allowPublic
      ?'Write access is required on '+repo+'.'
      :'Sandbox writes require a private repository with push permission.')
  }
  return async(method,path,body)=>{
    const rel=path.startsWith(root+'/')?path.slice(root.length+1):''
    if(method==='POST'&&/^issues\/\d+\/comments$/.test(rel)){
      if(typeof body?.body!=='string'||!body.body.trim()||body.body.length>6000)throw Error('Provide a comment body.')
      return writeApi('POST',path,{body:body.body})
    }
    if(method==='POST'&&rel==='issues'){
      if(typeof body?.title!=='string'||!body.title.trim()||body.title.length>256)throw Error('Provide a short issue title (1–256 characters).')
      if(typeof body?.body!=='string'||!body.body.trim()||body.body.length>12000)throw Error('Provide an issue body (1–12,000 characters).')
      const payload={title:body.title.trim(),body:body.body.trim()}
      if(Array.isArray(body.labels)&&body.labels.length){
        payload.labels=body.labels.filter(l=>typeof l==='string'&&l.trim()).slice(0,10)
      }
      return writeApi('POST',path,payload)
    }
    if(method==='PATCH'&&/^issues\/\d+$/.test(rel)){
      const allowed=['open','closed']
      if(!allowed.includes(body?.state))throw Error('Only open or closed state updates are allowed.')
      const payload={state:body.state}
      if(body.state==='closed'&&['completed','not_planned'].includes(body.state_reason))payload.state_reason=body.state_reason
      return writeApi('PATCH',path,payload)
    }
    throw Error('Writer only permits issues, comments, and open/close updates on '+repo+'.')
  }
}

export async function repoReader(repo,api=read){
  const canonical=normalizeRepoRef(repo)
  const root='repos/'+canonical
  const meta=await api(root)
  if(!meta?.full_name||meta.full_name.toLowerCase()!==canonical.toLowerCase()){
    throw Error('Repository '+canonical+' was not found.')
  }
  const actualRoot='repos/'+meta.full_name
  const actualRootLower=actualRoot.toLowerCase()
  return async path=>{
    if(path.startsWith('search/issues?')){
      const params=new URLSearchParams(path.slice(path.indexOf('?')+1))
      if(isAllowedSearch(params,meta.full_name.toLowerCase())){
        return api('search/issues?'+params)
      }
    }else if(path.toLowerCase()===actualRootLower||path.toLowerCase()===actualRootLower+'/commits/'+encodeURIComponent(meta.default_branch).toLowerCase()||
        path.toLowerCase().startsWith(actualRootLower+'/')&&allowedRepoReadRel.test(path.slice(actualRoot.length+1))){
      return api(path)
    }
    throw Error('This desk only reads the connected repository.')
  }
}
