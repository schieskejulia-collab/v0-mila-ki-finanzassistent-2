// Fixed SHA-256 values of two archived, explicitly fictitious invoices.
// Shared by browser UI, Netlify API and the initial dedicated host policy.
export const PILOT_FIXTURES=Object.freeze({
  'valid-xrechnung.pdf':'45c1a736996bbb1ad8be968d18b6b8f481f110b335308d4bc5e69dc8149a07e2',
  'visible-amount-conflict.pdf':'4698dcdf2a62e3d73fa6919ac0ecadbde6f3120d7c7e8af678578888ca3cd96a',
})
export const isPilotFixtureHash=hash=>typeof hash==='string'&&Object.values(PILOT_FIXTURES).includes(hash)
