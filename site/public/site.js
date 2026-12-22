// The hero demo. Holding the key (on the page, or the real right Option key) makes the headline
// lift with the voice; letting go writes the finished sentence. No microphone is used.
(() => {
  const PHRASES = [
    ['um hey sam are you free for lunch on tuesday no wait wednesday', 'Hey Sam, are you free for lunch on Wednesday?'],
    ['so the the invoice went out this morning you should have it by now', 'The invoice went out this morning. You should have it by now.'],
    ['okay can you uh send me the slides before the call', 'Can you send me the slides before the call?'],
  ]
  const WORD_MS = 190
  const demo = document.getElementById('demo')
  const hero = document.querySelector('.hero')
  const key = document.getElementById('key')
  const text = document.getElementById('demo-text')
  const bars = [...document.querySelectorAll('#pill i')]
  const letters = [...document.querySelectorAll('#voice-line span')]
  const now = letters.map(() => 0)
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
  const caret = '<i class="caret"></i>'

  let turn = 0
  let started = 0
  let shown = 0
  let state = 'idle'
  let frame = 0
  let glow = 0
  let timer = 0

  // Two slow waves and a fast one: uneven like speech, never random jitter.
  const level = (ms, i) => {
    const s = ms / 1000
    const wave = Math.sin(s * 7.1 + i * 1.15) * 0.5 + Math.sin(s * 11.3 - i * 0.7) * 0.3 + Math.sin(s * 3.2 + i * 0.4) * 0.2
    return Math.min(1, Math.max(0.04, 0.55 + wave * 0.62))
  }

  function draw(ms) {
    const listening = state === 'listening'
    let moving = listening
    letters.forEach((letter, i) => {
      const target = listening ? level(ms, i) : 0
      now[i] += (target - now[i]) * (listening ? 0.28 : 0.14)
      if (Math.abs(target - now[i]) > 0.004) moving = true
      else now[i] = target
      if (!calm) letter.style.setProperty('--t', now[i].toFixed(3))
    })
    const loud = now.reduce((sum, t) => sum + t, 0) / now.length
    glow += ((listening ? 0.45 + loud : 0) - glow) * 0.12
    if (glow > 0.01) moving = true
    else glow = 0
    if (!calm) hero.style.setProperty('--level', glow.toFixed(3))
    if (listening) {
      if (!calm) bars.forEach((bar, i) => (bar.style.transform = `scaleY(${level(ms, i * 1.7).toFixed(2)})`))
      const words = PHRASES[turn][0].split(' ')
      const count = Math.min(words.length, Math.floor((ms - started) / WORD_MS))
      if (count !== shown) {
        shown = count
        text.innerHTML = `<span class="heard">${words.slice(0, count).map((word, i) => `<span style="--t:${level(i * 260, i).toFixed(2)}">${word}</span>`).join(' ')}</span>${caret}`
      }
    }
    frame = moving ? requestAnimationFrame(draw) : 0
  }
  const run = () => { if (!frame) frame = requestAnimationFrame(draw) }

  function start() {
    if (state === 'listening') return
    clearTimeout(timer)
    state = 'listening'
    started = performance.now()
    shown = 0
    text.setAttribute('aria-live', 'off')
    text.innerHTML = caret
    demo.classList.remove('is-writing')
    demo.classList.add('is-listening')
    run()
  }

  function stop() {
    if (state !== 'listening') return
    state = 'writing'
    demo.classList.replace('is-listening', 'is-writing')
    bars.forEach((bar) => (bar.style.transform = ''))
    timer = setTimeout(() => {
      text.setAttribute('aria-live', 'polite')
      text.innerHTML = `<span class="typed">${PHRASES[turn][1]}</span>${caret}`
      turn = (turn + 1) % PHRASES.length
      state = 'idle'
      demo.classList.remove('is-writing')
    }, 480)
  }

  key.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return
    key.setPointerCapture(event.pointerId)
    start()
  })
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) key.addEventListener(name, stop)
  key.addEventListener('contextmenu', (event) => event.preventDefault())
  const holds = (event) => event.code === 'AltRight' || (event.target === key && (event.code === 'Space' || event.code === 'Enter'))
  addEventListener('keydown', (event) => {
    if (!holds(event)) return
    event.preventDefault()
    if (!event.repeat) start()
  })
  addEventListener('keyup', (event) => { if (holds(event)) stop() })
  addEventListener('blur', stop)

  // Writing styles, with the samples the app itself shows.
  const sample = document.getElementById('style-sample')
  const options = [...document.querySelectorAll('.styles button')]
  for (const option of options)
    option.addEventListener('click', () => {
      for (const other of options) other.setAttribute('aria-pressed', String(other === option))
      sample.textContent = option.dataset.sample
    })
})()
