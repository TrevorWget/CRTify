import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// jsdom logs and throws for canvas APIs it does not implement. Tests that need
// pixels supply their own canvas; this only keeps module-level canvas setup quiet.
HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,';

afterEach(() => {
  cleanup();
});
