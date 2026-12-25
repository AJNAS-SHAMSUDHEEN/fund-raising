'use client';

import { useState, useEffect } from 'react';
import { isLocalTestMode, resetLocalTestDb } from '@/lib/firebase/localTestStore';
import { FlaskConical, RotateCcw } from 'lucide-react';

export default function LocalTestBanner() {
  const [active, setActive] = useState(false);

  useEffect(() => {
    setActive(isLocalTestMode());
  }, []);

  if (!active) return null;

  const handleReset = () => {
    if (confirm('Reset local test sandbox database to clean initial test fixtures?')) {
      resetLocalTestDb();
      window.location.reload();
    }
  };

  return (
    <div
      className="no-print"
      style={{
        background: 'linear-gradient(90deg, #1E1B4B 0%, #312E81 100%)',
        color: '#E0E7FF',
        fontSize: '0.76rem',
        fontWeight: 600,
        padding: '6px 14px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '12px',
        flexWrap: 'wrap',
        borderBottom: '1px solid rgba(165, 180, 252, 0.25)',
        zIndex: 100,
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
        <FlaskConical size={14} color="#FDE047" />
        <span>
          <strong style={{ color: '#FEF08A' }}>LOCAL TEST SANDBOX ACTIVE</strong> — All offers, UPI attempts, UTRs &amp; verifications run locally (Production Firebase untouched).
        </span>
      </span>
      <button
        type="button"
        onClick={handleReset}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          padding: '2px 8px',
          borderRadius: '6px',
          background: 'rgba(255, 255, 255, 0.12)',
          border: '1px solid rgba(255, 255, 255, 0.25)',
          color: '#FFFFFF',
          fontSize: '0.72rem',
          fontWeight: 700,
          cursor: 'pointer',
        }}
      >
        <RotateCcw size={12} />
        <span>Reset Test Data</span>
      </button>
    </div>
  );
}
