import {startPortalServer} from './portal-server.js'

const handle=await startPortalServer()
console.log(handle.url)

for(const sig of ['SIGINT','SIGTERM']){
  process.once(sig,async()=>{
    await handle.close()
    process.exit(0)
  })
}
