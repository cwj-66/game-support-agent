(() => {
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!finePointer || reducedMotion) return;

  document.querySelectorAll('main h2, main h3').forEach(heading => heading.setAttribute('data-kinetic', ''));

  document.querySelectorAll('[data-kinetic]').forEach(element => {
    const accessibleText = element.textContent.trim();
    const lines = element.innerHTML.split(/<br\s*\/?\s*>/i).map(line => line.replace(/<[^>]+>/g, '').trim());
    element.innerHTML = '';
    const accessible = document.createElement('span');
    accessible.className = 'sr-only';
    accessible.textContent = accessibleText;
    element.appendChild(accessible);

    lines.forEach((line, lineIndex) => {
      line.split(/\s+/).filter(Boolean).forEach((word, wordIndex, words) => {
        const wordElement = document.createElement('span');
        wordElement.className = 'kinetic-word';
        wordElement.setAttribute('aria-hidden', 'true');
        Array.from(word).forEach(character => {
          const char = document.createElement('span');
          char.className = 'kinetic-char';
          char.dataset.char = 'true';
          char.dataset.ch = character;
          wordElement.appendChild(char);
        });
        element.appendChild(wordElement);
        if (wordIndex < words.length - 1) element.appendChild(document.createTextNode(' '));
      });
      if (lineIndex < lines.length - 1) element.appendChild(document.createElement('br'));
    });

    const chars = Array.from(element.querySelectorAll('[data-char]'));
    const radius = 160;
    const pull = .16;
    let centers = [];
    let frame = 0;
    let mouseX = -10000;
    let mouseY = -10000;
    let active = false;
    let strength = 12;

    const measure = () => {
      strength = parseFloat(getComputedStyle(element).fontSize) * pull;
      const bounds = element.getBoundingClientRect();
      centers = chars.map(char => {
        const rect = char.getBoundingClientRect();
        return { x: rect.left - bounds.left + rect.width / 2, y: rect.top - bounds.top + rect.height / 2 };
      });
    };

    const render = () => {
      frame = 0;
      const bounds = element.getBoundingClientRect();
      chars.forEach((char, index) => {
        const dx = mouseX - (bounds.left + centers[index].x);
        const dy = mouseY - (bounds.top + centers[index].y);
        const distance = Math.hypot(dx, dy) || 1;
        const proximity = Math.max(0, 1 - distance / radius);
        const eased = proximity * proximity * (3 - 2 * proximity);
        char.style.setProperty('--k', eased.toFixed(3));
        char.style.setProperty('--dx', (dx / distance * eased * strength).toFixed(2));
        char.style.setProperty('--dy', (dy / distance * eased * strength).toFixed(2));
      });
    };

    const schedule = () => { if (!frame) frame = requestAnimationFrame(render); };
    element.addEventListener('pointerenter', () => { active = true; measure(); });
    element.addEventListener('pointermove', event => {
      if (!active) { active = true; measure(); }
      mouseX = event.clientX;
      mouseY = event.clientY;
      schedule();
    });
    element.addEventListener('pointerleave', () => {
      active = false;
      mouseX = -10000;
      mouseY = -10000;
      schedule();
    });
    window.addEventListener('resize', measure);
  });
})();
