export async function sample(arg){
  if(!/^[a-z0-9_-]+\/[a-z0-9_][a-z0-9_.-]*$/i.test(arg)) throw Error('Expected owner/repository')
  const get=async path=>{
    const response=await fetch('https://api.github.com/repos/'+arg+path,{redirect:'error',signal:AbortSignal.timeout(15000)})
    if(!response.ok) throw Error(response.status===404?'Repository or branch not found. Use a public repository.':response.status===403||response.status===429?'GitHub declined access. Check rate limits and try later.':'GitHub returned '+response.status)
    return response.json()
  }
  const repo=await get('')
  const revision=(await get('/commits/'+encodeURIComponent(repo.default_branch))).sha
  const items=[]
  for(let page=1;page<=2;page++){
    const batch=await get('/issues?state=open&sort=created&direction=asc&per_page=5&page='+page)
    for(const row of batch) items.push({id:row.number,title:row.title,type:row.pull_request?'PR':'Issue',
      updated:row.updated_at,protected:row.locked||row.draft===true})
    if(batch.length<5) break
  }
  if(!items.length) throw Error('No open items')
  return {repo:repo.full_name,revision,mode:'preview',items,at:new Date().toISOString(),
    evidence:'Oldest open sample · titles only. Activity, code, prior decisions and eligibility not verified. No GitHub writes.'}
}
