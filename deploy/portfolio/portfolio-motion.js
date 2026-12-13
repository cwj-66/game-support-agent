(() => {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (window.Lenis && !reducedMotion.matches) {
    const lenis = new Lenis({
      duration: 1.1,
      easing: value => Math.min(1, 1.001 - Math.pow(2, -10 * value)),
      smoothWheel: true,
      wheelMultiplier: .95,
      touchMultiplier: 1.5,
      syncTouch: false
    });
    const raf = time => { lenis.raf(time); requestAnimationFrame(raf); };
    requestAnimationFrame(raf);
  }
  const loader = document.querySelector('.portfolio-loader') || document.createElement('div');
  if (!loader.isConnected) {
    loader.className = 'portfolio-loader';
    loader.innerHTML = '<div class="portfolio-loader-mark"><span>陈卫健</span><span class="portfolio-loader-dot"></span></div><span class="portfolio-loader-caption">作品集</span>';
    document.body.appendChild(loader);
  }
  loader.setAttribute('aria-hidden', 'true');

  const radiusAt = point => Math.hypot(Math.max(point.x, innerWidth - point.x), Math.max(point.y, innerHeight - point.y)) + 8;
  const hideLoader = () => {
    if (!loader.classList.contains('is-active')) return;
    if (reducedMotion.matches) { loader.classList.remove('is-active'); return; }
    let point = { x: innerWidth / 2, y: innerHeight / 2 };
    try {
      const saved = JSON.parse(sessionStorage.getItem('portfolio-transition-origin'));
      if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) point = saved;
      sessionStorage.removeItem('portfolio-transition-origin');
    } catch {}
    const animation = loader.animate([
      { clipPath: `circle(${radiusAt(point)}px at ${point.x}px ${point.y}px)` },
      { clipPath: `circle(0px at ${point.x}px ${point.y}px)` }
    ], { duration: 640, easing: 'cubic-bezier(.77,0,.175,1)', fill: 'forwards' });
    animation.finished.then(() => loader.classList.remove('is-active')).catch(() => loader.classList.remove('is-active'));
  };
  if (!reducedMotion.matches && !document.querySelector('.preloader')) {
    loader.classList.add('is-active');
    const ready = document.fonts ? document.fonts.ready : Promise.resolve();
    ready.then(hideLoader).catch(hideLoader);
    window.setTimeout(hideLoader, 1600);
  } else {
    hideLoader();
  }

  if (!reducedMotion.matches) {
    requestAnimationFrame(() => document.documentElement.classList.add('motion-intro'));
  }

  const revealTargets = document.querySelectorAll('.section-head, .section-heading, .case-lead, .approach, .case-principle, .project-card, .feature-list, .screens, .metrics, .case-grid-2, .case-grid-3, .home-project .hero, .home-project .project-context');
  if ('IntersectionObserver' in window && !reducedMotion.matches) {
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
    revealTargets.forEach((target, index) => {
      target.classList.add('motion-reveal');
      target.dataset.revealDelay = String(index % 3);
      if (target.getBoundingClientRect().top < window.innerHeight * 0.92) target.classList.add('is-visible');
      else observer.observe(target);
    });
  }

  document.querySelectorAll('.button').forEach(button => {
    button.addEventListener('pointermove', event => {
      const bounds = button.getBoundingClientRect();
      button.style.setProperty('--mx', `${event.clientX - bounds.left}px`);
      button.style.setProperty('--my', `${event.clientY - bounds.top}px`);
    });
  });

  document.addEventListener('click', event => {
    const link = event.target.closest('a[href]');
    if (!link || reducedMotion.matches || event.defaultPrevented || link.target || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const destination = new URL(link.href, location.href);
    if (destination.origin !== location.origin || destination.protocol !== location.protocol) return;
    if (destination.pathname === location.pathname && destination.search === location.search) return;
    if (link.hasAttribute('download')) return;
    event.preventDefault();
    const point = { x: event.clientX, y: event.clientY };
    try { sessionStorage.setItem('portfolio-transition-origin', JSON.stringify(point)); } catch {}
    loader.querySelector('.portfolio-loader-caption').textContent = '正在打开';
    loader.classList.add('is-active');
    const animation = loader.animate([
      { clipPath: `circle(0px at ${point.x}px ${point.y}px)` },
      { clipPath: `circle(${radiusAt(point)}px at ${point.x}px ${point.y}px)` }
    ], { duration: 560, easing: 'cubic-bezier(.77,0,.175,1)', fill: 'forwards' });
    let navigated = false;
    const navigate = () => { if (!navigated) { navigated = true; window.location.href = destination.href; } };
    animation.finished.then(navigate, navigate);
    window.setTimeout(navigate, 900);
  });

  window.addEventListener('pageshow', event => {
    if (event.persisted) hideLoader();
  });
})();
