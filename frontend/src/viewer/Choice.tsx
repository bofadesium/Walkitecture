/** A labeled menu for something about how the plan looks. */
export default function Choice<Id extends string>({ label, options, value, onPick }: {
  label: string;
  options: readonly { id: Id; label: string }[];
  value: Id;
  onPick: (id: Id) => void;
}) {
  return (
    <label className="setting">
      {label}
      <select value={value} onChange={(event) => onPick(event.target.value as Id)} aria-label={label}>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
