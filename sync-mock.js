// Explicitly loaded only by tests. In-memory transactional/idempotent server model.
// Never performs fetch/XHR or creates an account in the application.
const HSKMockTransport=(()=>{
 function create(){
  const receipts=new Map(),attempts=new Map(),faults=new Map();let gate=Promise.resolve(),accepted=0;
  const key=op=>JSON.stringify([op.profile_id,op.learner_id,op.source,op.attempt_id]);
  function error(code,message,remote){return Object.assign(new Error(message),{code,remote})}
  function fault(attempt_id,kind){faults.set(attempt_id,kind)}
  async function accept(op,identity){
   if(identity.profile_id!==op.profile_id||identity.learner_id!==op.learner_id)throw error(403,'Wrong owner');
   if(op.schema_version!==1)throw error(422,'Unsupported schema');
   if(await HSKAdapters.hash(op.payload)!==op.payload_hash)throw error(422,'Hash mismatch');
   const operationHash=await HSKAdapters.hash(op),previous=receipts.get(op.operation_id);
   if(previous){if(previous.operationHash!==operationHash)throw error(422,'Operation ID reused with different bytes');return structuredClone(previous.ack)}
   const k=key(op),current=attempts.get(k),mode=faults.get(op.attempt_id);
   if(mode==='offline')throw error(503,'Local mock unavailable');
   if(mode==='conflict')throw error(409,'Mock revision conflict',current||{revision:99});
   if(op.base_revision!==(current?.revision||0)||op.revision!==op.base_revision+1||current&&current.device_id!==op.device_id)throw error(409,'Revision or writer conflict',current);
   if(current&&['completed','abandoned'].includes(current.payload.status))throw error(409,'Terminal attempt',current);
   const ack={operation_id:op.operation_id,revision:op.revision,payload_hash:op.payload_hash,profile_id:op.profile_id,learner_id:op.learner_id};
   attempts.set(k,structuredClone(op));receipts.set(op.operation_id,{operationHash,ack});accepted++;
   if(mode==='lose_ack'){faults.delete(op.attempt_id);throw error(503,'ACK lost after commit')}
   return structuredClone(ack);
  }
  return {fault,send(op,identity){
   // Serialize mock transactions, including simultaneous expired-lease retries.
   const result=gate.then(()=>accept(op,identity));gate=result.catch(()=>{});return result;
  },inspect(){return {accepted,attempts:structuredClone([...attempts.values()]),receipts:receipts.size}}};
 }
 return Object.freeze({create});
})();
