const assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
function testTarget(){
 if(!process.env.HSK_QA_URL){
  const local=spawnSync('supabase',['status','-o','json'],{encoding:'utf8'});
  assert.equal(local.status,0,'Start local Supabase first');
  const keys=JSON.parse(local.stdout);
  assert.match(keys.API_URL,/^http:\/\/(127\.0\.0\.1|localhost):54321$/);
  return keys;
 }
 const {HSK_QA_URL:url,HSK_QA_CONFIRMED_TARGET:confirmed,HSK_QA_PUBLISHABLE_KEY:publicKey,HSK_QA_ADMIN_KEY:adminKey}=process.env;
 if(url!==confirmed||!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url))throw Error('An explicitly confirmed hosted project origin is required');
 if(!publicKey?.startsWith('sb_publishable_')||!adminKey||adminKey===publicKey)throw Error('Supply separate project keys through the local environment');
 return {API_URL:url,ANON_KEY:publicKey,SERVICE_ROLE_KEY:adminKey};
}
function browserEnvironment(){
 const env={...process.env};delete env.HSK_QA_ADMIN_KEY;return env;
}
function apiHeaders(keys,token=keys.SERVICE_ROLE_KEY){
 const admin=token===keys.SERVICE_ROLE_KEY;
 return {apikey:admin?token:keys.ANON_KEY,...(!token.startsWith('sb_')?{Authorization:'Bearer '+token}:{}),
  'Content-Type':'application/json',Prefer:'return=representation'};
}
module.exports={testTarget,browserEnvironment,apiHeaders};
