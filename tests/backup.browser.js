// Run as an async function with DevTools evaluate_script/sourcePath on a NEW
// isolated context at the local test server. Never run on the user's profile.
async () => {
 const checks=[];
 const check=(ok,name)=>{if(!ok)throw new Error(name);checks.push(name)};
 check(await read()===undefined,'isolated empty database');
 navigate('account');
 document.querySelector('#backup-file').closest('details').open=true;
 const empty=JSON.stringify(state);
 // Exercise the delegated file input event, not just the parser.
 const transfer=new DataTransfer();transfer.items.add(new File([empty],'backup.json',{type:'application/json'}));
 const input=document.querySelector('#backup-file');input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));
 while(busy)await new Promise(r=>setTimeout(r,10));
 check(!!backupPreview&&await read()===undefined,'file selection previews without writing');
 check(document.documentElement.scrollWidth===window.innerWidth,'no horizontal overflow');
 check(document.activeElement.dataset.action==='backup-confirm','confirmation receives focus');
 // Abort a real IndexedDB transaction AFTER its put request succeeds.
 const put=IDBObjectStore.prototype.put;
 IDBObjectStore.prototype.put=function(...args){const r=put.apply(this,args);r.addEventListener('success',()=>this.transaction.abort());return r};
 try{await restoreBackup()}finally{IDBObjectStore.prototype.put=put}
 check(await read()===undefined&&!!backupPreview,'real transaction abort keeps original and preview');
 document.querySelector('[data-action="backup-confirm"]').click();
 while(busy)await new Promise(r=>setTimeout(r,10));
 check(JSON.stringify(await read())===empty,'confirmation commits complete snapshot');
 // Inspect exact generated download bytes, suppressing the download in this test.
 const create=URL.createObjectURL,click=HTMLAnchorElement.prototype.click;let blob;
 URL.createObjectURL=b=>{blob=b;return create(b)};HTMLAnchorElement.prototype.click=function(){};
 try{exportData()}finally{URL.createObjectURL=create;HTMLAnchorElement.prototype.click=click}
 check(JSON.stringify(JSON.parse(await blob.text()))===empty,'export JSON round-trip');
 await selectBackup(new File(['{'],'broken.json'));
 check(!backupPreview&&JSON.stringify(await read())===empty,'invalid file preserves saved state');
 await selectBackup(new File([empty],'backup.json'));
 // A second document has an independent snapshot but shares the real database.
 const frame=document.createElement('iframe');frame.src=location.href;document.body.append(frame);
 await new Promise(r=>frame.onload=r);
 while(!frame.contentWindow.eval('!!state'))await new Promise(r=>setTimeout(r,10));
 await frame.contentWindow.eval("act('start')");
 const other=JSON.stringify(await read());await restoreBackup();
 check(JSON.stringify(await read())===other&&document.querySelector('#storage-message').textContent.includes('другой вкладке'),'concurrent document cannot be overwritten');
 frame.remove();
 return checks;
}
