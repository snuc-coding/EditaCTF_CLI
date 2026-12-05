// The `exit` command: a confirmation pop-up, and the screen left behind when the
// browser will not let a page close its own tab.
import { useEffect, useRef } from "react"

const BUTTON = "cursor-pointer rounded border border-term-border px-3 py-1 hover:bg-term-page"

export function ExitDialog({ onAnswer }: { onAnswer: (leave: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current?.showModal(), [])
  return (
    <dialog
      ref={ref}
      aria-labelledby="exit-title"
      // Escape
      onCancel={(e) => {
        e.preventDefault()
        onAnswer(false)
      }}
      className="m-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-term-border bg-term-bg p-4 font-mono text-sm text-term-fg shadow-xl backdrop:bg-black/60"
    >
      <h2 id="exit-title" className="font-bold text-term-accent">
        Close the terminal?
      </h2>
      <p className="mt-2">You will stay logged in on this browser.</p>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" autoFocus className={BUTTON} onClick={() => onAnswer(false)}>
          Cancel
        </button>
        <button type="button" className={`${BUTTON} text-term-warn`} onClick={() => onAnswer(true)}>
          Exit
        </button>
      </div>
    </dialog>
  )
}

export function ClosedScreen({ onReopen }: { onReopen: () => void }) {
  return (
    <main className="backdrop flex min-h-[100dvh] items-center justify-center px-4 font-mono text-sm text-term-fg">
      <div data-testid="closed" className="rounded-lg border border-term-border bg-term-bg p-6 text-center shadow-xl">
        <p className="font-bold text-term-accent">Session closed.</p>
        <p className="mt-2">Your browser keeps this tab open; close it with Ctrl+W (⌘W on a Mac).</p>
        <button type="button" className={`${BUTTON} mt-4`} onClick={onReopen}>
          Reopen terminal
        </button>
      </div>
    </main>
  )
}
