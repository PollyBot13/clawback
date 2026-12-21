import {execFile} from 'node:child_process'
import {createServer} from 'node:http'
import {readFileSync,mkdirSync,existsSync} from 'node:fs'
import {demo,register,hash} from './desk.js'
import {sample} from './github.js'
import {investigate,check} from './investigate.js'
mkdirSync('.data',{recursive:true,mode:0o700})
const db=register(process.env.CLAWBACK_DB||'.data/desk.sqlite')
const port=Number(process.env.PORT||4317)
const host='127.0.0.1:'+port
const read=name=>existsSync('.data/'+name+'.json')?JSON.parse(readFileSync('.data/'+name+'.json')):null
async function models(){
  const r=await fetch('http://127.0.0.1:11434/api/tags',{redirect:'error',signal:AbortSignal.timeout(2500)})
  return (await r.json()).models.map(m=>m.name).filter(n=>/^[a-z0-9._:/-]+$/i.test(n)&&!/(embed|cloud)/i.test(n)).sort()
}
function sandbox(round){
  if(!round) return demo
  if(!Number.isSafeInteger(round)||!db.history().some(d=>d.id===round&&d.packet.mode==='simulation')) throw Error()
  return {...demo,round}
}
function describe(packet){
  return {packet,key:hash(packet)}
}
let running
createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
  res.setHeader('X-Content-Type-Options','nosniff')
  if(req.headers.host!==host) return res.writeHead(403).end()
  const send=data=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(data))
  try{
    if(req.method==='GET'){
      if(req.url==='/models') return send(await models().catch(()=>[]))
      if(req.url.startsWith('/state?')){
        const params=new URL(req.url,'http://'+host).searchParams
        const packet=params.has('repo')?db.lookup(params.get('repo')):read('public')
        if(packet) db.remember(packet)
        const current=sandbox(Number(params.get('round')))
        return send({demo:describe(current),public:packet&&describe(packet),history:db.history()})
      }
      const file=new Map([['/choices.js',['choices.js','text/javascript']],['/',['index.html','text/html']],['/app.js',['app.js','text/javascript']],['/style.css',['style.css','text/css']]]).get(req.url)
      if(!file) return res.writeHead(404).end()
      return res.writeHead(200,{'Content-Type':file[1]+'; charset=utf-8'}).end(readFileSync(file[0]))
    }
    if(req.method!=='POST'||req.headers.origin!=='http://'+host||req.headers['content-type']!=='application/json') return res.writeHead(403).end()
    let body=''
    req.setEncoding('utf8')
    for await(const part of req){body+=part;if(body.length>100000)throw Error()}
    const input=JSON.parse(body)
    if(req.url==='/sample'){
      try{
        const packet=await sample(input.repo)
        return send({key:db.remember(packet),repo:packet.repo})
      }catch(e){return res.writeHead(400).end(e.message==='fetch failed'?'Cannot reach GitHub. Check your connection.':e.message)}
    }
    if(req.url==='/cancel'){
      if(running&&running.id===input.id)running.controller.abort()
      return send({ok:true})
    }
    if(req.url==='/analyze'){
      if(typeof input.id!=='string'||!input.id)throw Error()
      if(running&&!running.controller.signal.aborted) return res.writeHead(409).end('Another analysis is running. Try again shortly.')
      const controller=new AbortController()
      running={id:input.id,controller}
      res.on('close',()=>controller.abort())
      try{
        if(!(await models()).includes(input.model)) throw Error()
        controller.signal.throwIfAborted()
        return send(await investigate(demo,input.model,controller.signal))
      }catch{
        return res.writeHead(503).end('No usable assessment. Check OpenClaw and the selected Ollama model, or review manually.')
      }finally{if(running?.controller===controller)running=null}
    }
    if(req.url==='/save'){
      const packet=input.sim?sandbox(input.round):db.lookup(input.key)
      if(!packet||hash(packet)!==input.key) throw Error()
      const advice=input.advice&&input.sim?{...check(packet,input.advice),model:input.advice.model}:null
      const {question,reason,exceptions,rows}=input.plan
      const id=db.save(packet,{question,reason,exceptions,rows:rows.map(({id,action,reply})=>({id,action,reply})),advice})
      db.run(id,input.fail===true)
    }else if(req.url==='/resume') db.run(input.id)
    else return res.writeHead(404).end()
    send({ok:true})
  }catch{res.writeHead(409).end('Check the plan and reload if evidence has changed or this decision already exists.')}
}).on('error',error=>{
  if(error.code!=='EADDRINUSE') throw error
  console.error('Port '+port+' is already in use. If Clawback is open, finish or copy your draft, then press Control-C in its Terminal and launch again. Otherwise choose another PORT.')
  process.exitCode=1
}).listen(port,'127.0.0.1',()=>{
  console.log('http://'+host)
  if(process.argv.includes('--open')) execFile('open',['http://'+host])
})
