const nativeTransitionsAllowed = !/MicroMessenger/i.test(navigator.userAgent);
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
if (nativeTransitionsAllowed && document.startViewTransition) document.documentElement.classList.add('view-flips-supported');
// Native cross-document transitions cover login, project details and return links.
document.addEventListener('click', (event) => {
  const link = event.target.closest('a[href]');
  if (!link || link.target || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const destination = new URL(link.href, location.href);
  if (destination.origin !== location.origin) return;
  const direction = link.classList.contains('home-return') || link.textContent.includes('返回') ? 'previous' : 'next';
  document.documentElement.dataset.flipDirection = direction;
  try { sessionStorage.setItem('portfolio-flip-direction', direction); } catch {}
});
const handleNavigationTransition = (event) => {
  if (event.viewTransition) {
    event.viewTransition.ready.catch(() => {});
    event.viewTransition.finished.catch(() => {});
  }
};
window.addEventListener('pageswap', handleNavigationTransition);
window.addEventListener('pagereveal', (event) => {
  handleNavigationTransition(event);
  try { document.documentElement.dataset.flipDirection = sessionStorage.getItem('portfolio-flip-direction') || 'next'; } catch {}
});

const login = document.querySelector('#login-form');
if (login) {
  const input = login.querySelector('input');
  const error = document.querySelector('#login-error');
  const button = login.querySelector('[type="submit"]');
  login.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = '正在验证…';
    error.textContent = '';
    try {
      const response = await fetch('/auth/login', {
        method: 'POST', headers: {'Content-Type': 'application/json', 'X-Portfolio-Request': '1'},
        body: JSON.stringify({password: input.value.trim()}),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '验证失败，请重试。');
      input.value = '';
      window.location.replace('/');
    } catch (reason) {
      error.textContent = reason.message || '暂时无法连接，请稍后再试。';
      input.focus();
    } finally {
      button.disabled = false;
      button.innerHTML = '进入作品集 <span aria-hidden="true">↗</span>';
    }
  });
  document.querySelector('#show-password').addEventListener('click', (event) => {
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    event.currentTarget.textContent = reveal ? '隐藏' : '显示';
    event.currentTarget.setAttribute('aria-pressed', String(reveal));
  });
}
document.querySelectorAll('[data-logout]').forEach((button) => {
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = '正在退出…';
    try {
      const response = await fetch('/auth/logout', {method: 'POST', headers: {'X-Portfolio-Request': '1'}});
      if (!response.ok) throw new Error();
      try {
        Object.keys(sessionStorage).filter(key => key.startsWith('demo-chat:') || ['gsa_player_token', 'gsa_player_profile'].includes(key)).forEach(key => sessionStorage.removeItem(key));
        localStorage.setItem('gsa_demo_epoch', String(Date.now()));
      } catch {}
      window.location.replace('/login');
    } catch {
      button.textContent = '退出失败，重试';
      button.disabled = false;
    }
  });
});
document.querySelectorAll('[data-carousel]').forEach((carousel) => {
  const slides = [...carousel.querySelectorAll('[data-slide]')];
  const tabs = [...carousel.querySelectorAll('[data-slide-to]')];
  let selected = 0;
  const experience = carousel.dataset.carousel === 'experience';
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const stage = carousel.querySelector('.slide-stage, .home-screen-stage');
  let transitioning = false;
  let requested = 0;
  let queued = null;
  const show = async (index, direction = 'next', animate = true) => {
    const target = ((index % slides.length) + slides.length) % slides.length;
    requested = target;
    if (transitioning) { queued = {target, direction, animate}; return; }
    if (target === selected) return;
    transitioning = true;
    carousel.setAttribute('aria-busy', 'true');
    const previous = slides[selected];
    const update = () => {
      selected = target;
      slides.forEach((slide, i) => { slide.hidden = i !== selected; });
      slides[selected].dataset.direction = direction;
      stage.scrollTop = 0;
      window.scrollTo({top: 0, behavior: 'instant'});
      tabs.forEach((tab) => {
        const active = Number(tab.dataset.slideTo) === selected;
        tab.classList.toggle('active', active);
        tab.setAttribute('aria-current', active ? (experience ? 'step' : 'true') : 'false');
      });
      carousel.querySelector('[data-slide-count]').textContent = `${String(selected + 1).padStart(2, '0')} / ${String(slides.length).padStart(2, '0')}`;
      carousel.querySelector('[data-slide-label]').textContent = slides[selected].dataset.title;
      history.replaceState(null, '', experience ? `#page-${selected + 1}` : `#work-${selected + 1}`);
      if (experience) {
        const tab = tabs[selected];
        const nav = tab.parentElement;
        nav.scrollLeft = Math.max(0, tab.offsetLeft - nav.offsetLeft - nav.clientWidth / 2 + tab.clientWidth / 2);
      }
    };
    try {
      document.documentElement.dataset.flipDirection = direction;
      if (animate && !reducedMotion.matches && nativeTransitionsAllowed && document.startViewTransition) {
        const transition = document.startViewTransition(update);
        transition.ready.catch(() => {});
        await transition.finished.catch(() => {});
      } else if (animate && !reducedMotion.matches) {
        previous.classList.add(direction === 'previous' ? 'is-leaving-previous' : 'is-leaving-next');
        await new Promise((resolve) => setTimeout(resolve, 180));
        previous.classList.remove('is-leaving-next', 'is-leaving-previous');
        update();
        await new Promise((resolve) => setTimeout(resolve, 420));
      } else {
        update();
      }
    } finally {
      previous.classList.remove('is-leaving-next', 'is-leaving-previous');
      transitioning = false;
      carousel.setAttribute('aria-busy', 'false');
      if (queued) {
        const next = queued; queued = null;
        void show(next.target, next.direction, next.animate);
      }
    }
  };
  carousel.querySelector('[data-prev]').addEventListener('click', () => show(requested - 1, 'previous'));
  carousel.querySelector('[data-next]').addEventListener('click', () => show(requested + 1));
  tabs.forEach((tab) => tab.addEventListener('click', () => {
    const index = Number(tab.dataset.slideTo);
    show(index, index < selected ? 'previous' : 'next');
  }));
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') || document.querySelector('dialog[open]') || carousel.closest('[hidden]')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      show(requested + (event.key === 'ArrowRight' ? 1 : -1), event.key === 'ArrowRight' ? 'next' : 'previous');
    }
  });
  let touchStart = null;
  stage.addEventListener('touchstart', (event) => {
    if (event.target.closest('button, a, .git-evidence-grid') || event.touches.length !== 1) return;
    touchStart = {x: event.touches[0].clientX, y: event.touches[0].clientY};
  }, {passive: true});
  stage.addEventListener('touchend', (event) => {
    if (!touchStart || !event.changedTouches.length) return;
    const dx = event.changedTouches[0].clientX - touchStart.x;
    const dy = event.changedTouches[0].clientY - touchStart.y;
    touchStart = null;
    if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.6) show(requested + (dx < 0 ? 1 : -1), dx < 0 ? 'next' : 'previous');
  }, {passive: true});
  if (experience && /^#page-[1-7]$/.test(location.hash)) show(Number(location.hash.slice(6)) - 1, 'next', false);
  if (!experience && /^#work-[1-2]$/.test(location.hash)) show(Number(location.hash.slice(6)) - 1, 'next', false);
});
const evidenceDialog = document.querySelector('#evidence-dialog');
if (evidenceDialog) {
  const image = document.querySelector('#evidence-dialog-image');
  document.querySelectorAll('[data-image]').forEach((button) => {
    button.addEventListener('click', () => {
      image.src = button.dataset.image;
      document.querySelector('#original-image-link').href = button.dataset.image;
      image.alt = button.dataset.title;
      document.querySelector('#evidence-dialog-title').textContent = button.dataset.title;
      evidenceDialog.showModal();
    });
  });
  evidenceDialog.querySelector('[data-close-dialog]').addEventListener('click', () => evidenceDialog.close());
  evidenceDialog.addEventListener('click', (event) => {
    if (event.target === evidenceDialog) {
      const rect = evidenceDialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) evidenceDialog.close();
    }
  });
}
window.addEventListener('pageshow', async (event) => {
  if (event.persisted && document.querySelector('[data-logout]')) {
    try {
      const response = await fetch('/auth/check', {cache: 'no-store'});
      if (!response.ok) window.location.replace('/login');
    } catch { window.location.reload(); }
  }
});
