import { chromium, webkit } from "playwright-core"
import { createServer } from "node:http"
import fs from "node:fs"
import path from "node:path"

const root = path.join(process.env.RUNNER_TEMP, "browser-inputs")
const site = path.join(root, "dist")
const hd = path.join(root, "res-test-1080.mp4")
const speech = path.join(root, "feed-test.mp4")
const points = JSON.parse(fs.readFileSync(path.join(root, "points.json")))
const engine = process.env.ENGINE
const live = process.env.DEPLOYED_FEED === "true"
const testOrigin = process.env.TEST_ORIGIN?.trim()
const pin = process.env.TEST_PIN?.trim()
delete process.env.TEST_ORIGIN
delete process.env.TEST_PIN
const types = {
  html: "text/html",
  js: "text/javascript",
  wasm: "application/wasm",
  css: "text/css",
  svg: "image/svg+xml",
  json: "application/json",
  woff2: "font/woff2",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
}
const server = createServer((req, res) => {
  const end = (code) => {
    res.writeHead(code)
    res.end()
  }
  if (req.headers.host !== "127.0.0.1:" + server.address().port || req.method !== "GET") return end(403)
  const url = new URL(req.url, "http://127.0.0.1")
  const file = path.resolve(site, "." + (path.extname(url.pathname) ? url.pathname : "/index.html"))
  if (!file.startsWith(site + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile())
    return end(404)
  const size = fs.statSync(file).size
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "")
  const start = range ? Number(range[1]) : 0,
    stop = range?.[2] ? Math.min(size - 1, Number(range[2])) : size - 1
  if (start > stop) return end(416)
  if (range) res.setHeader("Content-Range", "bytes " + start + "-" + stop + "/" + size)
  res.writeHead(range ? 206 : 200, {
    "Content-Type": types[path.extname(file).slice(1)] || "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Content-Length": stop - start + 1,
    "Content-Security-Policy": "connect-src 'self' blob:; object-src 'none'; frame-ancestors 'none'",
  })
  fs.createReadStream(file, { start, end: stop })
    .on("error", () => res.destroy())
    .pipe(res)
})
const rows = []
let browser, origin, page, stage, errors, blocked, started
const round = (x) => Math.round(x * 100) / 100
function record(name, status, metrics = {}) {
  const safe = Object.fromEntries(Object.entries(metrics).filter(([, v]) => Number.isFinite(v)))
  rows.push({ name, status, ...safe })
  fs.writeFileSync("results.json", JSON.stringify(rows, null, 2))
  const message =
    name +
    " · " +
    status +
    " · " +
    Object.entries(safe)
      .map(([k, v]) => k + " " + round(v))
      .join(" · ")
  console.log(message)
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "- " + message + "\n")
  if (status !== "pass") process.exitCode = 1
}
function check(condition) {
  if (!condition) throw Error()
}
const el = (s) => page.locator(s).first()
async function ready(selector, timeout = 240000) {
  await page.waitForFunction(
    (s) => (document.querySelector(s) || document.querySelector("[role=alert]") ? true : false),
    selector,
    { timeout },
  )
  check(!(await page.locator("[role=alert]").count()))
  await el(selector).waitFor({ state: "visible" })
}
async function upload(file) {
  stage = "upload"
  const choose = page.getByRole("button", { name: /^Choose (video|file)$/i }).first()
  await choose.waitFor()
  const pending = page.waitForEvent("filechooser")
  await choose.click()
  started = performance.now()
  await (await pending).setFiles(file)
  stage = "analysis"
}
async function measure(selector, metrics) {
  await ready(selector)
  metrics.readySeconds = round((performance.now() - started) / 1000)
}
async function play() {
  stage = "playback"
  await page.waitForFunction(() => document.querySelector("video")?.readyState >= 2)
  if (await el("video").evaluate((v) => v.paused)) await el("button[aria-label=Play]").click()
  await page.waitForFunction(() => {
    const v = document.querySelector("video")
    return v && !v.paused && v.currentTime > 0.25 && !v.seeking
  })
}
async function test(name, route, run) {
  stage = "open"
  errors = blocked = 0
  const metrics = {}
  const before = performance.now()
  let result = "pass"
  try {
    page = await browser.newPage({
      viewport: { width: 1440, height: 960 },
      locale: "en-US",
      serviceWorkers: "block",
    })
    page.setDefaultTimeout(20000)
    page.on("pageerror", () => errors++)
    await page.route("**/*", (r) => {
      const u = new URL(r.request().url())
      if (
        live &&
        r.request().method() !== "GET" &&
        !(stage === "sign in" && u.pathname === "/unlock" && r.request().method() === "POST")
      ) {
        blocked++
        return r.abort()
      }
      if (u.origin === origin || ["data:", "blob:"].includes(u.protocol)) return r.continue()
      blocked++
      return r.abort()
    })
    await page.goto(origin + route, { waitUntil: "domcontentloaded" })
    await run(metrics)
    stage = "runtime"
    check(!errors && !blocked && !(await page.locator("[role=alert]").count()))
  } catch (e) {
    result = stage + (e.name === "TimeoutError" ? " timeout" : " failed")
  } finally {
    if (page)
      await page
        .context()
        .close()
        .catch(() => {})
    page = null
    record(name, result, {
      ...metrics,
      errors,
      blocked,
      elapsedSeconds: round((performance.now() - before) / 1000),
    })
  }
}
async function overlays(kind, metrics) {
  stage = "overlay"
  await play()
  await el("button[aria-label=Pause]").click()
  stage = "reference"
  const counts = await page.evaluate(
    async ({ points, kind }) => {
      const v = document.querySelector(".picture video"),
        c = document.querySelector(".picture canvas")
      const ctx = c.getContext("2d")
      let matches = 0,
        active = 0,
        activeMatches = 0
      for (const p of points) {
        await new Promise((resolve, reject) => {
          const timeout = setTimeout(reject, 5000)
          v.addEventListener(
            "seeked",
            () => {
              clearTimeout(timeout)
              resolve()
            },
            { once: true },
          )
          v.currentTime = p.t
        })
        await new Promise((resolve) => setTimeout(resolve, 100))
        const x = Math.max(0, Math.floor((p.x - p.w * 0.78) * c.width)),
          y = Math.max(0, Math.floor((p.y - p.h * 0.93) * c.height))
        const data = ctx.getImageData(
          x,
          y,
          Math.ceil(p.w * 1.56 * c.width),
          Math.ceil(p.h * 1.78 * c.height),
        ).data
        let yellow = 0,
          blue = 0,
          green = 0
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 180) continue
          if (data[i] > 225 && data[i + 1] > 180 && data[i + 2] < 105) yellow++
          if (data[i] < 125 && data[i + 1] > 100 && data[i + 2] > 230) blue++
          if (data[i] < 125 && data[i + 1] > 230 && data[i + 2] > 155) green++
        }
        if (kind === "faces" ? green > 45 : p.active ? yellow > 45 : blue > 45 && yellow < 45) matches++
        if (p.active) {
          active++
          if (yellow > 45) activeMatches++
        }
      }
      return { matches, active, activeMatches }
    },
    { points, kind },
  )
  metrics.referenceSamples = points.length
  metrics.matched = counts.matches
  if (kind !== "faces") {
    metrics.activeSamples = counts.active
    metrics.activeMatches = counts.activeMatches
    check(counts.active > 0 && counts.activeMatches > 0)
  }
  check(points.length >= 10 && counts.matches / points.length >= 0.85)
}
async function suite() {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  origin = "http://127.0.0.1:" + server.address().port
  browser =
    engine === "webkit"
      ? await webkit.launch({ headless: false })
      : await chromium.launch({ channel: engine, headless: false, args: ["--mute-audio"] })
  if (live) {
    const target = new URL(testOrigin)
    check(target.protocol === "https:" && target.origin === testOrigin && /^\d{4}$/.test(pin))
    origin = target.origin
    return feed()
  }
  await test("Browser", "/", async (m) => {
    m.version = parseInt(browser.version())
    Object.assign(
      m,
      await page.evaluate(async () => {
        const config = { codec: "avc1.640028", codedWidth: 1920, codedHeight: 1080 }
        const supported = async (hardwareAcceleration) => {
          try {
            return Number(
              (await VideoDecoder.isConfigSupported({ ...config, hardwareAcceleration })).supported,
            )
          } catch {
            return 0
          }
        }
        return {
          cores: navigator.hardwareConcurrency,
          h264: await supported("no-preference"),
          hardwareHint: await supported("prefer-hardware"),
          offscreen: Number(typeof OffscreenCanvas === "function"),
          audioDecoder: Number(typeof AudioDecoder === "function"),
        }
      }),
    )
    stage = "codec support"
    check(m.h264 && m.offscreen && m.audioDecoder)
  })
  await test("Live faces", "/faces", async (m) => {
    await upload(hd)
    await page.waitForFunction(() => document.querySelector("video")?.src.startsWith("blob:"))
    await play()
    await ready(".count .found", 20000)
    m.width = await el("video").evaluate((v) => v.videoWidth)
    check(m.width === 1920)
  })
  await test("Every frame", "/faces/analyze", async (m) => {
    await page.getByRole("button", { name: "Every frame", exact: true }).click()
    await upload(hd)
    await measure(".timing .scans", m)
    m.frames = parseInt(await el(".scans span:nth-child(3) b").innerText())
    check(m.frames === 384)
    await overlays("faces", m)
  })
  for (const name of ["Balanced", "Fast", "High Accuracy"]) {
    await test(name, "/speakers", async (m) => {
      await page.getByRole("button", { name, exact: true }).click()
      await upload(hd)
      await measure(".voice-report", m)
      m.voiceSeconds = Number((await el(".audio-time").innerText()).match(/[\d.]+/)[0])
      m.trackingSeconds = round(m.readySeconds - m.voiceSeconds)
      check(m.voiceSeconds > 0 && m.trackingSeconds > 0)
      await overlays("speakers", m)
    })
  }
  await test("Transcription", "/whistle", async (m) => {
    await upload(speech)
    await measure(".transcript .body-text", m)
    m.words = (await el(".transcript .body-text").innerText()).trim().split(/\s+/).length
    stage = "transcript length"
    check(m.words > 12)
  })
  await test("Captions", "/subtitles", async (m) => {
    await upload(speech)
    await measure(".script-list button", m)
    m.sentences = await page.locator(".script-list button").count()
    stage = "caption seek"
    await page.locator(".script-list button").nth(1).click()
    await ready(".caption-overlay .spoken", 15000)
    check(await el("video").evaluate((v) => v.currentTime > 0))
    const word = await el(".caption-overlay .spoken").innerText()
    await play()
    stage = "word progression"
    await page.waitForFunction((previous) => {
      const current = document.querySelector(".caption-overlay .spoken")?.textContent
      return !!current && current !== previous
    }, word)
  })
  await test("Clip discovery", "/clips", async (m) => {
    await upload(speech)
    // The demo has a timeline before upload finishes. Require the selected video.
    await measure('.cl-player.has-video video[src^="blob:"]', m)
    await page.waitForFunction(() => {
      const player = document.querySelector(".cl-player video")
      return player?.videoWidth > 0 && Math.abs(player.duration - 32) < 0.5
    })
    stage = "clip timeline"
    await page.waitForFunction(
      () => Number(document.querySelector(".cl-tabs button span")?.textContent) > 0,
      null,
      { timeout: 90000 },
    )
    m.clips = Number(await el(".cl-tabs button span").innerText())
    await el(".cl-tabs button:nth-child(2)").click()
    await ready(".cl-results")
  })
  await test("Vertical preview", "/reframe", async (m) => {
    await upload(hd)
    await measure(".reframe-file", m)
    await play()
    stage = "framing"
    await el(".reframe-modes button:nth-child(2)").click()
    await el(".force-layout input").check()
    check(await el(".force-layout input").isChecked())
    await el(".reframe-modes button:first-child").click()
    check((await el(".reframe-modes button:first-child").getAttribute("aria-pressed")) === "true")
    check(
      await el(".portrait-screen canvas").evaluate(
        (c) => c.width > 0 && Math.abs(c.width / c.height - 9 / 16) < 0.01,
      ),
    )
  })
  await feed()
}
async function feed() {
  await test("Ranked feed", live ? "/" : "/feed", async (m) => {
    if (live) {
      stage = "sign in"
      await el('input[type="password"]').fill(pin)
      await el('button[type="submit"]').click()
      await ready(".feed-drop", 30000)
    }
    await upload(speech)
    await page.getByRole("button", { name: "Cancel", exact: true }).click()
    await upload(speech)
    await measure(".feed-overlay", m)
    await play()
    stage = "ranking"
    const rank = async () => Number((await el(".feed-overlay b").innerText()).slice(1))
    const score = async () => parseInt(await el(".feed-score").innerText())
    check((await rank()) === 1)
    m.clips = Number(await el('[aria-label="Clip number"]').getAttribute("max"))
    const best = await score()
    await el(".feed-save").click()
    check((await el(".feed-save").getAttribute("aria-pressed")) === "true")
    await el('[aria-label="Next clip"]').click()
    check((await rank()) === 2 && (await score()) <= best)
    await el('[aria-label="Previous clip"]').click()
    check((await rank()) === 1)
    stage = "swipe"
    await page.setViewportSize({ width: 390, height: 844 })
    const box = await el(".portrait-screen").boundingBox()
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.5, { steps: 8 })
    await page.mouse.up()
    await page.waitForFunction(() => document.querySelector(".feed-overlay b")?.textContent === "#2")
    stage = "export"
    await page.setViewportSize({ width: 1440, height: 960 })
    const expectedDuration = Number(await el('[aria-label="Preview position"]').getAttribute("max"))
    const t = performance.now()
    const [download] = await Promise.all([
      Promise.race([
        page.waitForEvent("download", { timeout: 180000 }),
        el("[role=alert]")
          .waitFor({ state: "visible", timeout: 180000 })
          .then(() => {
            throw Error()
          }),
      ]),
      el(".feed-actions .feed-cta").click(),
    ])
    m.exportSeconds = round((performance.now() - t) / 1000)
    const local = await download.path()
    check(fs.statSync(local).size > 10000)
    stage = "export playback"
    if (live) {
      await page.setContent(
        '<input type="file"><video muted controls></video><button aria-label="Play">Play</button>',
      )
      await page.evaluate(() => {
        const video = document.querySelector("video")
        document.querySelector("input").onchange = (e) => (video.src = URL.createObjectURL(e.target.files[0]))
        document.querySelector("button").onclick = () => video.play()
      })
    } else await page.goto(origin + "/faces")
    await el("input[type=file]").setInputFiles({
      name: "clip." + (download.suggestedFilename().endsWith(".webm") ? "webm" : "mp4"),
      mimeType: download.suggestedFilename().endsWith(".webm") ? "video/webm" : "video/mp4",
      buffer: fs.readFileSync(local),
    })
    await page.waitForFunction(() => document.querySelector("video")?.src.startsWith("blob:"))
    await play()
    Object.assign(
      m,
      await el("video").evaluate((v) => ({
        width: v.videoWidth,
        height: v.videoHeight,
        clipSeconds: v.duration,
      })),
    )
    check(Math.abs(m.width / m.height - 9 / 16) < 0.01)
    check(Math.abs(m.clipSeconds - expectedDuration) < 0.5)
    stage = "export pixels"
    check(
      await el("video").evaluate((v) => {
        const c = document.createElement("canvas")
        c.width = 32
        c.height = 56
        const ctx = c.getContext("2d")
        ctx.drawImage(v, 0, 0, 32, 56)
        const pixels = ctx.getImageData(0, 0, 32, 56).data.filter((_, i) => i % 4 === 1)
        return Math.max(...pixels) - Math.min(...pixels) > 20
      }),
    )
  })
}
try {
  await suite()
} catch {
  record("Harness", browser ? "interrupted" : "browser launch failed")
} finally {
  await browser?.close().catch(() => {})
  server.close()
}
