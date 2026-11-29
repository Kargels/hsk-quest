// In-memory test deployment: only public config goes to the browser/cache.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const {serialize,versionSource}=require('../scripts/build-offline-manifest.cjs');
async function start(config){
 const root=path.resolve(__dirname,'..'),manifest=JSON.parse(fs.readFileSync(path.join(root,'offline-manifest.json'))),files=new Map();
 for(const r of manifest.resources)files.set(r.url,fs.readFileSync(path.join(root,r.url)));
 files.set('sync-config.js',Buffer.from('globalThis.HSK_SYNC_CONFIG='+JSON.stringify(config)+';'));
 manifest.version='t04-'+crypto.createHash('sha256').update(JSON.stringify(config)+manifest.version).digest('hex').slice(0,20);
 files.set('offline-version.js',Buffer.from(versionSource(manifest.version)));
 for(const r of manifest.resources){const b=files.get(r.url);r.bytes=b.length;r.sha256=crypto.createHash('sha256').update(b).digest('hex')}
 manifest.bytes=manifest.resources.reduce((n,r)=>n+r.bytes,0);
 files.set('offline-manifest.js',Buffer.from(serialize(manifest)));files.set('offline-manifest.json',Buffer.from(JSON.stringify(manifest)));files.set('sw.js',fs.readFileSync(path.join(root,'sw.js')));
 const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://localhost');const name=decodeURIComponent(u.pathname).replace(/^\/hsk-quest\//,'')||'index.html';const b=files.get(name);
  if(!u.pathname.startsWith('/hsk-quest/')||!b){res.writeHead(404);res.end();return}
  res.writeHead(200,{'Content-Type':({'.js':'text/javascript','.json':'application/json','.css':'text/css','.html':'text/html','.mp3':'audio/mpeg'}[path.extname(name)]||'text/plain'),'Cache-Control':'no-store'});res.end(b);
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));return {url:`http://127.0.0.1:${server.address().port}/hsk-quest/`,close:()=>new Promise(r=>{server.closeAllConnections();server.close(r)})};
}
module.exports={start};
