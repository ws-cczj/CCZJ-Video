const colours = ['#ffc766','#ff6683','#85eaff','#c59aff','#ff9550','#81ffce']
const random = Math.random

function shell(x: number, y: number, start: number) {
  const colour = colours[Math.floor(random() * colours.length)]
  const ring = random() < .35
  return {
    x, y, start, colour, from: .15 + random() * .7, exploded: false,
    sparks: Array.from({ length: 96 }, (_, i) => {
      const angle = i * Math.PI * 2 / 96
      const speed = ring ? (i % 3 ? 1 : .54) : Math.sqrt(random())
      return { dx: Math.cos(angle) * speed, dy: Math.sin(angle) * speed, life: .9 + random() * .9 }
    }),
  }
}

export function createSky(canvas: HTMLCanvasElement, reveal: (x: number, y: number) => void) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  let width = 0, height = 0, frame = 0, next = 0
  const shells: ReturnType<typeof shell>[] = []
  const resize = new ResizeObserver(() => {
    width = canvas.clientWidth
    height = canvas.clientHeight
    const scale = Math.min(devicePixelRatio, 2, 2400 / Math.max(1, width, height))
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
  })
  resize.observe(canvas)
  function launch(x = .16 + random() * .68, y = .16 + random() * .42) {
    if (shells.length >= 9) {
      const oldestBurst = shells.findIndex(shot => shot.exploded)
      if (oldestBurst < 0) return
      shells.splice(oldestBurst, 1)
    }
    shells.push(shell(x, y, performance.now()))
  }
  const draw = (now: number) => {
    frame = requestAnimationFrame(draw)
    if (!width || !height) return
    if (now >= next) {
      if (shells.length < 6) launch()
      next = now + 1150 + random() * 800
    }
    ctx.clearRect(0, 0, width, height)
    ctx.globalCompositeOperation = 'lighter'
    ctx.lineCap = 'round'
    const radius = Math.min(width, height) * .24
    for (const shot of shells) {
      const t = (now - shot.start) / 1000 - .84
      const x = width * shot.x, y = height * shot.y
      if (t < 0) {
        for (let i = 0; i < 22; i++) {
          const p = Math.max(0, 1 + t / .84 - i * .012)
          ctx.globalAlpha = (1 - i / 22) ** 2
          ctx.fillStyle = i < 3 ? '#fffbd1' : shot.colour
          ctx.fillRect(x + (width * shot.from - x) * (1 - p),
            y + (height - y) * (1 - p) ** 1.7, i ? 2 : 3, 4)
        }
        continue
      }
      if (!shot.exploded) {
        shot.exploded = true
        reveal(shot.x, shot.y)
      }
      const glow = ctx.createRadialGradient(x,y,0,x,y,radius)
      glow.addColorStop(0, shot.colour)
      glow.addColorStop(1, shot.colour + '00')
      ctx.globalAlpha = .5 * Math.exp(-4 * t)
      ctx.fillStyle = glow
      ctx.fillRect(x-radius, y-radius, radius*2, radius*2)
      const distance = radius * (1 - Math.exp(-2.8 * t))
      const trail = radius * (1 - Math.exp(-2.8 * Math.max(0, t - .075)))
      shot.sparks.forEach(({ dx, dy, life }, i) => {
        if (t >= life) return
        ctx.strokeStyle = i % 5 ? shot.colour : '#fff6c0'
        ctx.globalAlpha = Math.min(1, (life-t)*1.5) * (.82 + .18*Math.cos(21*t+i))
        ctx.lineWidth = i % 4 ? 1.6 : 2.5
        ctx.beginPath()
        ctx.moveTo(x+dx*trail, y+dy*trail+radius*.22*(t-.075)**2)
        ctx.lineTo(x+dx*distance, y+dy*distance+radius*.22*t*t)
        ctx.stroke()
      })
    }
    while (shells.length && now - shells[0].start > 2700) shells.shift()
  }
  frame = requestAnimationFrame(draw)
  return { launch, stop() { cancelAnimationFrame(frame); resize.disconnect(); ctx.clearRect(0,0,width,height) } }
}
