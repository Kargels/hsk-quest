async function openAccount(page){
 if(!await page.locator('#sync-panel').count())await page.getByRole('button',{name:'Личный кабинет',exact:true}).click();
 await page.locator('#sync-panel').waitFor();
}
async function openImport(page){
 await openAccount(page);
 const preview=page.locator('[data-action="sync-import-preview"]');
 if(!await preview.isVisible())await page.getByText('Перенести прежние результаты',{exact:true}).click();
 await preview.click();
}
async function openBackup(page){
 await openAccount(page);
 const input=page.locator('#backup-file');
 if(!await input.isVisible())await page.getByText('Резервные копии и прежние результаты',{exact:true}).click();
 return input;
}
module.exports={openAccount,openImport,openBackup};
