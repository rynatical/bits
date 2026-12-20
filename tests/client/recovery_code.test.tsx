// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { AuthView } from '../../src/components/AuthView.tsx';
import { cleanRecoveryCode, extractRecoveryCode } from '../../src/utils/recoveryCode.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('recovery code extraction and formatting', () => {
  const CODE = 'BITS-AB23-CD45-EF67-GH89';

  it.each([
    ['full Copy Code for Notes string', `bits recovery code (@sam): ${CODE}`, CODE],
    ['Notes string when handle is @bits', `bits recovery code (@bits): ${CODE}`, CODE],
    ['Notes string when handle is 20 chars starting with bits and code has no dashes', 'bits recovery code (@bits1234567890123456): bitsab23cd45ef67gh89', CODE],
    ['Notes string with zero-width spaces from Apple Notes', `bits recovery code (@sam): \u200BBITS-AB23\u200B-CD45-EF67-GH89\uFEFF`, CODE],
    ['Notes string with lowercase and no dashes', 'bits recovery code (@sam): bitsab23cd45ef67gh89', CODE],
    ['Notes string with spaces instead of dashes', 'bits recovery code (@sam): bits ab23 cd45 ef67 gh89', CODE],
    ['Notes string with Unicode en-dashes', 'bits recovery code (@sam): BITS\u2013AB23\u2013CD45\u2013EF67\u2013GH89', CODE],
    ['multiline Notes paste with extra text', `My stuff\nbits recovery code (@maya): ${CODE}.\nkeep safe`, CODE],
    ['lowercase with dashes', 'bits-ab23-cd45-ef67-gh89', CODE],
    ['lowercase without dashes', 'bitsab23cd45ef67gh89', CODE],
    ['uppercase without dashes', 'BITSAB23CD45EF67GH89', CODE],
    ['spaces and irregular whitespace', '  bits   ab23\t cd45 \n ef67  gh89  ', CODE],
    ['mixed dashes and spaces', 'BITS - ab23 cd45-ef67gh89', CODE],
    ['Notes text with four-letter words before the code', 'bits save this code now: bits ab23 cd45 ef67 gh89', CODE],
    ['bare 16 chars without BITS prefix', 'ab23cd45ef67gh89', CODE],
    ['bare dashed 16 chars without BITS prefix', 'ab23-cd45-ef67-gh89', CODE],
    ['already clean code', CODE, CODE],
  ])('extracts and formats %s', (_label, pasted, expected) => {
    expect(extractRecoveryCode(pasted)).toBe(expected);
    expect(cleanRecoveryCode(pasted)).toBe(expected);
  });

  it.each([
    ['empty string', ''],
    ['partial prefix', 'BITS'],
    ['short code while typing', 'BITS-AB23'],
    ['short invalid code', 'BITS-1'],
    ['unrelated text', 'hello world'],
  ])('leaves %s untouched so typing and editing still work', (_label, raw) => {
    expect(extractRecoveryCode(raw)).toBeNull();
    expect(cleanRecoveryCode(raw)).toBe(raw);
  });
});

describe('AuthView recovery code input', () => {
  const openRecover = () => {
    render(<AuthView accentColor="#C8F542" onAuthComplete={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Forgot password' }));
  };

  it.each([
    ['full Notes text', 'bits recovery code (@sam): BITS-AB23-CD45-EF67-GH89'],
    ['lowercase without dashes', 'bitsab23cd45ef67gh89'],
    ['spaces and lowercase', '  bits  ab23  cd45  ef67  gh89  '],
  ])('cleans %s on paste and submits the formatted code', async (_label, pasted) => {
    const recover = vi.spyOn(bitsApi, 'recover').mockResolvedValue({
      user: {
        id: 'u1',
        handle: 'sam',
        displayName: 'Sam',
        firstName: 'Sam',
        initials: 'SA',
        bio: '',
        avatarGradient: '#333',
        role: 'member',
      },
      recoveryCode: 'BITS-WXYZ-2345-6789-ABCD',
    });

    openRecover();
    const field = screen.getByLabelText(/Saved Recovery Code/i);
    fireEvent.change(screen.getByLabelText('Handle'), { target: { value: 'sam' } });
    fireEvent.change(field, { target: { value: pasted } });
    expect(field).toHaveValue('BITS-AB23-CD45-EF67-GH89');

    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'NewPassword123!' } });
    fireEvent.click(screen.getByRole('button', { name: /Reset Password/i }));

    await waitFor(() =>
      expect(recover).toHaveBeenCalledWith(
        expect.objectContaining({
          handle: 'sam',
          recoveryCode: 'BITS-AB23-CD45-EF67-GH89',
          newPassword: 'NewPassword123!',
        }),
        expect.any(AbortSignal)
      )
    );
  });
});
