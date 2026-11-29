// Reads local CLI keys in memory. Does not print keys or accept cloud URLs.
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const cwd=path.resolve(__dirname,'../..');
const status=spawnSync('supabase',['status','-o','json'],{cwd,encoding:'utf8'});
if(status.status!==0){console.error('Local Supabase unavailable. Start the isolated local stack first. Integration NOT run.');process.exit(2)}
let values;try{values=JSON.parse(status.stdout)}catch{console.error('Cannot read local Supabase status; no credentials printed');process.exit(2)}
const run=spawnSync(process.execPath,[path.join(__dirname,'api.cjs')],{cwd,stdio:'inherit',env:{...process.env,
 T05_API_URL:values.API_URL,T05_ANON_KEY:values.ANON_KEY,T05_SERVICE_ROLE_KEY:values.SERVICE_ROLE_KEY}});
process.exit(run.status??1);
