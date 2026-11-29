const HSKAuthForm=(()=>{
 function values(form){
  return {email:form.elements.email.value.trim(),password:form.elements.password.value};
 }
 function message(form,text){
  const output=form.querySelector('[data-auth-message]');
  if(output.textContent!==text)output.textContent=text;
 }
 function showPassword(form,visible){
  const password=form.elements.password,button=form.querySelector('[data-password-toggle]');
  password.type=visible?'text':'password';
  button.textContent=visible?'Скрыть':'Показать';
  button.setAttribute('aria-label',visible?'Скрыть пароль':'Показать пароль');
 }
 function clearPassword(form){form.elements.password.value='';showPassword(form,false)}
 function loginError(status,code){
  if(status===0)return 'Не удалось войти. Проверь подключение к интернету и попробуй снова.';
  if(status===429||code==='over_request_rate_limit')return 'Слишком много попыток входа. Подожди несколько минут и попробуй снова.';
  if(code==='invalid_credentials'||status===401&&!code)return 'Не удалось войти. Проверь email и пароль из реквизитов HSK Quest.';
  if(code==='email_not_confirmed')return 'Email ещё не подтверждён. Обратись к администратору HSK Quest.';
  if(code==='user_banned')return 'Вход для этого аккаунта заблокирован. Обратись к администратору HSK Quest.';
  if(status===403)return 'Сервис отказал во входе. Обратись к администратору HSK Quest.';
  return 'Сервис входа не ответил как ожидается. Попробуй ещё раз. Если ошибка повторится, сообщи администратору HSK Quest.';
 }
 document.addEventListener('click',event=>{
  const button=event.target.closest('[data-password-toggle]');
  if(button?.form)showPassword(button.form,button.form.elements.password.type==='password');
 });
 return Object.freeze({values,message,clearPassword,loginError});
})();
