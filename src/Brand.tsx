import { Link2 } from 'lucide-react';

/** Shared brand mark used by the shell and auth screens. */
export function Brand() {
  return (
    <div className="brand" title="OmniConnect – social inbox">
      <span className="brand-icon">
        <Link2 size={23} />
      </span>
      <span>
        Omni<b>Connect</b>
      </span>
    </div>
  );
}

export function Footer() {
  return <footer className="app-footer">OmniConnect · technical assessment prototype</footer>;
}
