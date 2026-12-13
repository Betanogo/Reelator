// Keeps an export running when the user leaves the app.
//
// Android Chrome freezes pages that go to the background, unless they are playing media.
// While exporting we loop an inaudible audio track and publish a media notification that
// shows the progress, re-take the screen wake lock whenever the app comes back, and post a
// system notification when the video is ready.

type WakeLock = { release(): Promise<void> }
type WakeNav = Navigator & { wakeLock?: { request(t: 'screen'): Promise<WakeLock> } }

let audio: HTMLAudioElement | null = null
let audioUrl = ''
let lock: WakeLock | null = null
let active = false
let lastPct = -1

/** 2 s of near-silent noise (about -90 dB): counts as "playing media", nobody can hear it. */
function silentWav(): string {
  const rate = 8000, n = rate * 2
  const buf = new ArrayBuffer(44 + n * 2)
  const v = new DataView(buf)
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ')
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  w(36, 'data'); v.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round((Math.random() - 0.5) * 2), true)
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }))
}

async function takeWakeLock() {
  if (!active || document.visibilityState !== 'visible') return
  try { lock = (await (navigator as WakeNav).wakeLock?.request('screen')) ?? null } catch { /* optional */ }
}

function onVisible() {
  if (document.visibilityState === 'visible') {
    takeWakeLock()
    if (active && audio?.paused) audio.play().catch(() => {})
  }
}

/** Call from the tap that starts the export (audio playback needs a user gesture). */
export async function startBackgroundExport(projectName: string): Promise<void> {
  active = true
  lastPct = -1
  if (!audioUrl) audioUrl = silentWav()
  audio ??= Object.assign(new Audio(audioUrl), { loop: true, volume: 1 })
  audio.play().catch(() => {})

  const ms = navigator.mediaSession
  if (ms) {
    ms.metadata = new MediaMetadata({ title: '내보내는 중…', artist: `Reelator · ${projectName}`, artwork: [{ src: './icon-512.png', sizes: '512x512', type: 'image/png' }] })
    ms.playbackState = 'playing'
    // pausing the notification would let Android freeze the export, so keep playing
    for (const a of ['pause', 'stop'] as MediaSessionAction[]) {
      try { ms.setActionHandler(a, () => { audio?.play().catch(() => {}) }) } catch { /* unsupported action */ }
    }
  }
  document.addEventListener('visibilitychange', onVisible)
  await takeWakeLock()

  // ask once, so we can say when the video is ready
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {})
  }
}

export function reportBackgroundProgress(pct: number): void {
  const p = Math.floor(pct)
  if (!active || p === lastPct || !navigator.mediaSession?.metadata) return
  lastPct = p
  navigator.mediaSession.metadata.title = `내보내는 중… ${p}%`
}

export async function stopBackgroundExport(result: 'done' | 'error' | 'cancelled'): Promise<void> {
  active = false
  document.removeEventListener('visibilitychange', onVisible)
  audio?.pause()
  if (navigator.mediaSession) {
    navigator.mediaSession.metadata = null
    navigator.mediaSession.playbackState = 'none'
  }
  lock?.release().catch(() => {})
  lock = null
  if (result === 'cancelled' || document.visibilityState === 'visible') return
  if (!('Notification' in window) || Notification.permission !== 'granted') return
  const title = result === 'done' ? '영상이 완성됐어요' : '내보내기에 실패했어요'
  const body = result === 'done' ? '눌러서 Reelator로 돌아가 공유하거나 저장하세요.' : '앱으로 돌아가서 다시 시도해 주세요.'
  try {
    const reg = await navigator.serviceWorker?.getRegistration()
    if (reg) await reg.showNotification(title, { body, icon: './icon-192.png', tag: 'reelator-export' })
    else new Notification(title, { body, icon: './icon-192.png' })
  } catch { /* notifications unavailable */ }
}
