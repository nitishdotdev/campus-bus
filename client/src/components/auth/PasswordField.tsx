import { useState, type ComponentProps } from 'react';

type PasswordFieldProps = Omit<ComponentProps<'input'>, 'type'> & { id: string; label: string };

export function PasswordField({ label, id, ...input }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="cb-password-row">
        <input {...input} id={id} type={visible ? 'text' : 'password'} />
        <button type="button" className="cb-password-toggle" aria-controls={id} onClick={() => setVisible(!visible)}>
          {visible ? 'Hide' : 'Show'}<span className="sr-only"> {label.toLowerCase()}</span>
        </button>
      </div>
    </div>
  );
}
