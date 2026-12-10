import { useState } from 'react';
import { parseInRange, clampOr } from '../lib/numberInput';

/**
 * Number field that keeps what the user types (empty, "-", "1" on the way to "12")
 * and only reports in-range numbers; on blur the text snaps to the clamped value.
 */
export default function NumberInput({ value, min, max, integer = false, onChange, ...rest }) {
  const [text, setText] = useState(String(value ?? ''));
  const [shown, setShown] = useState(value);

  // Follow value changes made outside this input
  if (value !== shown) {
    setShown(value);
    setText(String(value ?? ''));
  }

  const handleChange = e => {
    setText(e.target.value);
    const next = parseInRange(e.target.value, min, max, { integer });
    if (next !== null && next !== value) onChange(next);
  };

  const handleBlur = () => {
    const next = clampOr(text, min, max, value, { integer });
    setText(String(next ?? ''));
    if (next !== value) onChange(next);
  };

  return <input type="number" min={min} max={max} value={text} onChange={handleChange} onBlur={handleBlur} {...rest} />;
}
