// The notification sound: two short notes, synthesised so there is no file to serve.

// How long a tab keeps its claim, so the others stay quiet for the same notification
const CLAIM_MS = 3000
const NOTES = [880, 1320] // Hz
const NOTE_S = 0.15

let context: AudioContext | null = null

async function play() {
  context ??= new AudioContext()
  await context.resume()
  const start = context.currentTime
  for (const [i, frequency] of NOTES.entries()) {
    const at = start + i * NOTE_S
    const tone = context.createOscillator()
    const volume = context.createGain()
    tone.frequency.value = frequency
    volume.gain.setValueAtTime(0.15, at)
    volume.gain.exponentialRampToValueAtTime(0.001, at + NOTE_S)
    tone.connect(volume).connect(context.destination)
    tone.start(at)
    tone.stop(at + NOTE_S)
  }
}

// Called in every tab that hears of a notification; one of those able to play does.
export function chime(id: number) {
  // Browsers keep a page silent until it has been clicked or typed in
  const { userActivation } = navigator as { userActivation?: { hasBeenActive: boolean } } // newer than our DOM types
  if (typeof AudioContext !== "function" || !userActivation?.hasBeenActive) return
  navigator.locks
    ?.request(`edita-ctf:chime:${id}`, { ifAvailable: true }, async (lock) => {
      if (!lock) return
      await play()
      await new Promise((resolve) => setTimeout(resolve, CLAIM_MS))
    })
    .catch(() => {}) // no sound is not worth reporting
}
