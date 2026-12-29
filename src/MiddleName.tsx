import { splitMiddle } from './lib/names'

/** A tab's name. Where it does not fit, its middle gives way to "..." and its end stays (`.middle-head` in styles.css). */
export function MiddleName({ name }: { name: string }) {
  const [head, tail] = splitMiddle(name)
  return (
    <>
      <span className="middle-head">{head}</span>
      {tail && <span className="middle-tail">{tail}</span>}
    </>
  )
}
