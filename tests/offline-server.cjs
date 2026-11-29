// Isolated localhost fixture. Simulates release B and network faults without editing source.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {serialize,versionSource}=require('../scripts/build-offline-manifest.cjs');
const root=path.resolve(__dirname,'..'),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
async function start(){
 const state={release:'A',fail:null,alterFrame:false,offline:false,requests:[]};
 const base=JSON.parse(fs.readFileSync(path.join(root,'offline-manifest.json')));
 const b=structuredClone(base);b.version='t04-'+hash(base.version+'test-B').slice(0,20);
 const updatedIndex=Buffer.from(fs.readFileSync(path.join(root,'index.html'),'utf8')+'\n<!-- TEST RELEASE B -->\n');
 for(const entry of b.resources){let bytes;if(entry.url==='index.html')bytes=updatedIndex;if(entry.url==='offline-version.js')bytes=Buffer.from(versionSource(b.version));if(bytes){entry.bytes=bytes.length;entry.sha256=hash(bytes)}}b.bytes=b.resources.reduce((n,r)=>n+r.bytes,0);
 const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');state.requests.push(url.pathname);
  if(state.offline){res.writeHead(503);res.end('test offline');return}
  if(!url.pathname.startsWith('/hsk-quest/')){res.writeHead(404);res.end();return}
  let name=decodeURIComponent(url.pathname.slice('/hsk-quest/'.length))||'index.html';
  if(name===state.fail){res.writeHead(503);res.end('test missing asset');return}
  const target=path.resolve(root,name);if(!target.startsWith(root+path.sep)){res.writeHead(403);res.end();return}
  try{
   let bytes=fs.readFileSync(target);
   if(state.release==='B'){
    if(name==='offline-manifest.js')bytes=Buffer.from(serialize(b));
    if(name==='offline-manifest.json')bytes=Buffer.from(JSON.stringify(b));
    if(name==='offline-version.js')bytes=Buffer.from(versionSource(b.version));
    if(name==='index.html')bytes=updatedIndex;
    if(name==='sw.js')bytes=Buffer.concat([bytes,Buffer.from('\n// Test release B\n')]);
   }
   if(state.alterFrame&&name==='hanzi-frame.html')bytes=Buffer.concat([bytes,Buffer.from('\n<!-- altered in transit -->')]);
   const type={'.js':'text/javascript','.json':'application/json','.html':'text/html','.css':'text/css','.mp3':'audio/mpeg'}[path.extname(name)]||'text/plain';
   res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','Content-Length':bytes.length});res.end(bytes);
  }catch{res.writeHead(404);res.end('not found')}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 return {state,url:`http://127.0.0.1:${server.address().port}/hsk-quest/`,a:base,b,close:()=>new Promise(r=>server.close(r))};
}
module.exports={start};
