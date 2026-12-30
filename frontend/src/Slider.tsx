import { type InputHTMLAttributes, useRef } from "react";

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
  value: number;
  onChange(value: number): void;
  /** The slider, or the key that moves it, was let go of. */
  onDone?(): void;
}

/** A slider. It follows a finger at once, also one that only wants to scroll the page: then it goes back to where it was. */
export default function Slider({ value, onChange, onDone, ...rest }: Props) {
  const before = useRef(value);
  return (
    <input
      {...rest}
      type="range"
      value={value}
      onChange={(event) => onChange(event.target.valueAsNumber)}
      onPointerDown={() => {
        before.current = value;
      }}
      onPointerCancel={() => onChange(before.current)}
      onPointerUp={onDone}
      onKeyUp={onDone}
    />
  );
}
