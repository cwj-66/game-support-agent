const form = document.querySelector('#visitor-login-form');
if (form && !form.dataset.pinReady) {
  const digits = [...form.querySelectorAll('.pin-digit')];
  const error = form.querySelector('#login-error');
  const submit = form.querySelector('[type="submit"]');
  const submitLabel = '进入作品集 <span aria-hidden="true">↗</span>';
  form.noValidate = true;
  const distribute = (value, index) => {
    const numbers = value.replace(/[０-９]/g, character => String.fromCharCode(character.charCodeAt(0) - 0xfee0)).replace(/\D/g, '');
    if (!numbers) { digits[index].value = ''; return; }
    const start = numbers.length >= digits.length ? 0 : index;
    const chunk = numbers.slice(0, digits.length - start);
    if (start === 0 && numbers.length >= digits.length) digits.forEach(digit => { digit.value = ''; });
    [...chunk].forEach((number, offset) => { digits[start + offset].value = number; });
    digits[Math.min(start + chunk.length, digits.length - 1)].focus();
    error.textContent = '';
  };
  digits.forEach((input, index) => {
    input.maxLength = digits.length;
    input.addEventListener('input', () => {
      distribute(input.value, index);
    });
    input.addEventListener('focus', () => input.select());
    input.addEventListener('keydown', event => {
      if (event.key === 'Backspace' && !input.value && index > 0) digits[index - 1].focus();
      if (event.key === 'ArrowLeft' && index > 0) digits[index - 1].focus();
      if (event.key === 'ArrowRight' && index < 3) digits[index + 1].focus();
    });
    input.addEventListener('paste', event => {
      event.preventDefault();
      distribute(event.clipboardData.getData('text'), index);
    });
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const overflow = digits.findIndex(input => input.value.length > 1);
    if (overflow >= 0) distribute(digits[overflow].value, overflow);
    const password = digits.map(input => input.value).join('');
    if (digits.some(input => !/^\d$/.test(input.value))) {
      error.textContent='请填写完整的四位访问密码。';
      digits.find(input => !/^\d$/.test(input.value)).focus();
      return;
    }
    submit.disabled = true; submit.textContent='正在验证…'; error.textContent='';
    try {
      const response = await fetch('/auth/login', {method:'POST',headers:{'Content-Type':'application/json','X-Portfolio-Request':'1'},body:JSON.stringify({password})});
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 403) {
          digits.forEach(input => { input.disabled = true; });
          submit.dataset.blocked = '1';
        }
        throw new Error(data.error || '登录失败，请稍后再试。');
      }
      const requested = new URLSearchParams(location.search).get('next') || '/';
      try {
        Object.keys(sessionStorage).filter(key => key.startsWith('demo-chat:') || ['gsa_player_token', 'gsa_player_profile'].includes(key)).forEach(key => sessionStorage.removeItem(key));
        const epoch = String(Date.now());
        localStorage.setItem('gsa_demo_epoch', epoch);
        sessionStorage.setItem('gsa_demo_epoch', epoch);
      } catch {}
      const destination = new URL(requested, location.origin);
      location.replace(destination.origin === location.origin && destination.pathname !== '/login' ? destination.pathname + destination.search + destination.hash : '/');
    } catch (reason) {
      error.textContent=reason.message || '暂时无法连接，请稍后再试。';
      if (!submit.dataset.blocked) { digits.forEach(input => { input.value = ''; }); digits[0].focus(); }
    }
    finally { if (!submit.dataset.blocked) { submit.disabled=false; submit.innerHTML=submitLabel; } }
  });
  // Repair text entered before initialization in an older cached page.
  const overflow = digits.findIndex(input => input.value.length > 1);
  if (overflow >= 0) distribute(digits[overflow].value, overflow);
  form.querySelector('.pin-fields').disabled = false;
  submit.disabled = false;
  submit.innerHTML = submitLabel;
  form.dataset.pinReady = '1';
}
