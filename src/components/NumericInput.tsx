import React, { useEffect, useRef, useState } from 'react';

interface NumericInputProps {
  /** Current numeric value; NaN or '' renders as an empty field. */
  value: number | '';
  /** Called with the parsed number, or NaN when the field is cleared. */
  onChange: (value: number) => void;
  className?: string;
  placeholder?: string;
  /** Arrow-key step, same meaning as the native number input's step. */
  step?: string;
  required?: boolean;
}

// Text that may appear while typing a number, including the in-progress
// states "-", "-.", "." and "-1." that a native <input type="number">
// reports as an empty value. With a controlled numeric value that empty
// report parsed to NaN and React re-rendered the field from state, so a
// typed minus sign silently vanished and "-1.0" became "1.0" — negative
// share-count changes (buybacks) and negative growth rates could only be
// entered by arrow-key stepping below zero. Keeping the raw text locally
// (type="text" + inputMode="decimal") preserves those intermediate states;
// the parent still receives a plain number on every complete keystroke.
const TYPABLE = /^-?\d*\.?\d*$/;
const COMPLETE = /^-?(\d+(\.\d*)?|\.\d+)$/;

const formatValue = (value: number | ''): string =>
  value !== '' && Number.isFinite(value) ? String(value) : '';

export default function NumericInput({
  value,
  onChange,
  className,
  placeholder,
  step,
  required
}: NumericInputProps) {
  const [text, setText] = useState<string>(() => formatValue(value));
  const focusedRef = useRef(false);

  // Follow external changes (form reset, fetched price, switching the
  // stock being edited) without clobbering in-progress typing.
  useEffect(() => {
    if (!focusedRef.current) {
      setText(formatValue(value));
    }
  }, [value]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value;
    if (!TYPABLE.test(next)) return;
    setText(next);
    if (next === '') {
      onChange(NaN);
    } else if (COMPLETE.test(next)) {
      onChange(parseFloat(next));
    }
    // "-", "-." and "." are kept as text only; the parent keeps its last
    // complete value until a digit makes the entry parseable.
  };

  const handleBlur = () => {
    focusedRef.current = false;
    if (COMPLETE.test(text)) {
      // Normalize "-1." / "-0.50" / "007" to the stored number's spelling.
      setText(String(parseFloat(text)));
    } else if (text !== '') {
      // A lone "-" or "-." never became a number: revert to the value the
      // parent actually holds instead of saving an invented one.
      setText(formatValue(value));
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const stepSize = step ? parseFloat(step) : NaN;
    if (!Number.isFinite(stepSize) || stepSize <= 0) return;
    e.preventDefault();
    const current = COMPLETE.test(text) ? parseFloat(text) : 0;
    const decimals = (step?.split('.')[1] ?? '').length;
    const next = Number(
      (current + (e.key === 'ArrowUp' ? stepSize : -stepSize)).toFixed(decimals)
    );
    setText(String(next));
    onChange(next);
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      onChange={handleChange}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      className={className}
      placeholder={placeholder}
      required={required}
    />
  );
}
