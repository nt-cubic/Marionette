import { useCallback, useLayoutEffect, useState, type SetStateAction } from "react";

/**
 * Keep a field through tab switches and virtual list unmounts. Only the
 * current request object owns the draft. A new Agent process can reuse the
 * same request ID without inheriting text or file paths from its predecessor.
 */
export function createPromptDraft<T>() {
  const fields = new WeakMap<object, T>();
  return function usePromptDraft(owner: object, empty: () => T) {
    const initial = () => ({ owner, value: fields.get(owner) ?? empty() });
    const [field, setField] = useState(initial);
    if (field.owner !== owner) setField(initial);
    useLayoutEffect(() => {
      fields.set(field.owner, field.value);
    }, [field]);
    const update = useCallback((input: SetStateAction<T>) => {
      setField(previous => {
        // A native picker can finish after this card was replaced.
        if (previous.owner !== owner) return previous;
        const value = typeof input === "function" ? (input as (value: T) => T)(previous.value) : input;
        return Object.is(value, previous.value) ? previous : { owner, value };
      });
    }, [owner]);
    return [field.value, update] as const;
  };
}
