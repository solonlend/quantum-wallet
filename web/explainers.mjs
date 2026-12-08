// Each story has its own clock and remains usable as a static first scene.
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

for (const story of document.querySelectorAll('[data-explainer]')) {
  const scenes = [...story.querySelectorAll('[data-scene]')];
  const steps = [...story.querySelectorAll('[data-step]')];
  const caption = story.querySelector('[data-caption]');
  const playback = story.querySelector('[data-playback]');
  let current = 0;
  let playing = !reducedMotion.matches;
  let clock;

  function render() {
    scenes.forEach((scene, index) => { scene.toggleAttribute('hidden', index !== current); });
    steps.forEach((step, index) => {
      if (index === current) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    });
    caption.textContent = scenes[current].dataset.sceneCaption;
    // Automatic scene changes are not announced repeatedly to screen readers.
    caption.setAttribute('aria-live', playing ? 'off' : 'polite');
    playback.textContent = playing ? 'Pause' : 'Play';
    playback.setAttribute('aria-label', `${playing ? 'Pause' : 'Play'} animation`);
    story.dataset.playing = String(playing);
  }

  function schedule() {
    clearInterval(clock);
    if (playing) clock = setInterval(() => {
      current = (current + 1) % scenes.length;
      render();
    }, 4000);
  }

  steps.forEach((step, index) => step.addEventListener('click', () => {
    current = index;
    render();
    schedule();
  }));
  playback.addEventListener('click', () => {
    playing = !playing;
    render();
    schedule();
  });
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) playing = false;
    render();
    schedule();
  });
  render();
  schedule();
}
