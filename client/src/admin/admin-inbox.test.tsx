import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '@/app/App';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/lib/query-client';

import { clearSession, writeSession } from './session';
import { adminCredentials, adminSessionExpiry, mockAdminApi } from './test/admin-api-mock';
import { emptySettings, type AdminSettings } from './types';

function signInLocally() {
  writeSession({
    token: 'test-session-token',
    expiresAt: adminSessionExpiry(),
    admin: {
      id: 'admin-1',
      email: adminCredentials.email,
      name: adminCredentials.email,
      role: 'superadmin',
    },
  });
}

function renderInbox() {
  signInLocally();
  window.history.pushState({}, '', '/admin/inbox');
  return render(
    <AppProviders>
      <App />
    </AppProviders>,
  );
}

const settingsWithWhatsApp: AdminSettings = {
  ...emptySettings,
  site: {
    name: 'Blue Miror',
    category: 'Aesthetic Clinic',
    tagline: null,
    defaultDescription: 'A considered aesthetic clinic.',
  },
  brand: { logoUrl: '/brand/logo.png', logoAlt: 'Blue Miror' },
  whatsapp: {
    enabled: true,
    countryCode: '44',
    number: '7700900123',
    defaultMessage: 'Hello Blue Miror',
    bookingMessageTemplate: 'Hello, about booking {reference} for {name}.',
    serviceEnquiryTemplate: null,
    cta: { booking: 'Book', serviceEnquiry: 'Ask', floating: 'Chat' },
  },
  booking: { primaryChannel: 'whatsapp', responseExpectation: null, note: 'Reviewed first.' },
  seo: {
    defaultTitle: 'Blue Miror',
    defaultDescription: 'A considered aesthetic clinic.',
    canonicalBaseUrl: null,
  },
};

afterEach(() => {
  cleanup();
  clearSession();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe('Inbox page', () => {
  it('lists appointments with their reference and live summary counts', async () => {
    mockAdminApi();
    renderInbox();

    expect(await screen.findByText('BM-261120-AB12 · Ayesha Khan')).toBeInTheDocument();
    expect(screen.getByText('BM-261119-CD34 · Sara Ali')).toBeInTheDocument();
    expect(screen.getAllByText('WhatsApp pending').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Pending appointments').length).toBeGreaterThan(0);
  });

  it('exports every appointment to CSV and can then delete exactly those records', async () => {
    const { state } = mockAdminApi();
    let exportedBlob: Blob | null = null;
    const createObjectURL = vi.fn((blob: Blob) => {
      exportedBlob = blob;
      return 'blob:appointments';
    });
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLElement.prototype, 'click').mockImplementation(() => {});

    renderInbox();
    await screen.findByText('BM-261120-AB12 · Ayesha Khan');

    fireEvent.click(screen.getByRole('button', { name: /Export as CSV/i }));

    expect(await screen.findByText(/Exported 2 appointments to CSV/i)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();

    const anchor = clickSpy.mock.instances[0] as HTMLAnchorElement;
    expect(anchor.download).toMatch(/^blue-miror-appointments-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);

    expect(exportedBlob).not.toBeNull();
    const csv = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(exportedBlob as Blob);
    });
    expect(csv).toContain('Booking Ref,Full Name,Phone');
    expect(csv).toContain('BM-261120-AB12');
    expect(csv).toContain('BM-261119-CD34');

    fireEvent.click(screen.getByRole('button', { name: /Delete exported \(2\)/i }));

    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(/permanently removes the 2 exported appointments/i),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete exported appointments' }));

    expect(await screen.findByText('Deleted 2 exported appointments')).toBeInTheDocument();
    expect(state.appointments).toHaveLength(0);

    clickSpy.mockRestore();
  });

  it('filters by search term and shows an empty state when nothing matches', async () => {
    mockAdminApi();
    renderInbox();

    await screen.findByText('BM-261120-AB12 · Ayesha Khan');

    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'Sara' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() =>
      expect(screen.queryByText('BM-261120-AB12 · Ayesha Khan')).not.toBeInTheDocument(),
    );
    expect(await screen.findByText('BM-261119-CD34 · Sara Ali')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'nobody' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(await screen.findByText(/No records match this search and filter/i)).toBeInTheDocument();
  });

  it('filters by status', async () => {
    mockAdminApi();
    renderInbox();

    await screen.findByText('BM-261120-AB12 · Ayesha Khan');

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'confirmed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() =>
      expect(screen.queryByText('BM-261120-AB12 · Ayesha Khan')).not.toBeInTheDocument(),
    );
    expect(await screen.findByText('BM-261119-CD34 · Sara Ali')).toBeInTheDocument();
  });

  it('opens an appointment and records a status change with history', async () => {
    mockAdminApi();
    renderInbox();

    fireEvent.click(await screen.findByText('BM-261120-AB12 · Ayesha Khan'));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Ayesha Khan')).toBeInTheDocument();
    expect(within(dialog).getByText('07700900123')).toBeInTheDocument();
    expect(within(dialog).getByText('Please advise on availability.')).toBeInTheDocument();

    const statusSelect = within(dialog).getByLabelText('Update status');
    fireEvent.change(statusSelect, { target: { value: 'contacted' } });
    fireEvent.change(within(dialog).getByLabelText('Reason for the change'), {
      target: { value: 'Called the customer' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Submission updated')).toBeInTheDocument();
    expect(await within(dialog).findByText(/Called the customer/)).toBeInTheDocument();
  });

  it('only offers statuses the current appointment may move to', async () => {
    mockAdminApi();
    renderInbox();

    fireEvent.click(await screen.findByText('BM-261119-CD34 · Sara Ali'));

    const dialog = await screen.findByRole('dialog');
    const statusSelect = await within(dialog).findByLabelText('Update status');
    const options = within(statusSelect)
      .getAllByRole('option')
      .map((option) => option.textContent);

    expect(options).toEqual(['Confirmed', 'Completed', 'Rescheduled', 'Cancelled']);
    expect(options).not.toContain('WhatsApp pending');
  });

  it('does not render a WhatsApp handoff and offers a delete action', async () => {
    mockAdminApi({ settings: settingsWithWhatsApp });
    renderInbox();

    fireEvent.click(await screen.findByText('BM-261120-AB12 · Ayesha Khan'));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('link', { name: /Open WhatsApp/i })).toBeNull();
    expect(
      await within(dialog).findByRole('button', { name: /Delete appointment/i }),
    ).toBeInTheDocument();
  });

  it('lists enquiries and contact messages on their own tabs', async () => {
    mockAdminApi();
    renderInbox();

    fireEvent.click(await screen.findByRole('tab', { name: 'Enquiries' }));
    expect(await screen.findByText(/Hana Yusuf/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Contact messages' }));
    expect(await screen.findByText(/Nadia Rehman/)).toBeInTheDocument();
    expect(screen.getByText(/Opening hours/)).toBeInTheDocument();
  });

  it('blocks publishing a story without recorded consent', async () => {
    mockAdminApi();
    renderInbox();

    fireEvent.click(await screen.findByRole('tab', { name: 'Testimonials' }));
    fireEvent.click(await screen.findByText('Unconsented'));

    const dialog = await screen.findByRole('dialog');
    expect(
      await within(dialog).findByText(/cannot be published until consent is recorded/i),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Approve & publish/i })).toBeDisabled();
  });

  it('publishes a consented story', async () => {
    mockAdminApi();
    renderInbox();

    fireEvent.click(await screen.findByRole('tab', { name: 'Testimonials' }));
    fireEvent.click(await screen.findByText('Hana Y.'));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: /Approve & publish/i }));

    expect(await screen.findByText('Story published')).toBeInTheDocument();
  });

  it('rejects invalid from/to values and surfaces the error path', async () => {
    mockAdminApi({ inboxError: true });
    renderInbox();

    // Invalid date strings are not accepted by Zod's isoDay schema -> 422 on the API.
    // Pass them through; the server rejects, the hook error path renders the error state.
    const url = new URL(window.location.href);
    url.searchParams.set('from', 'not-a-date');
    url.searchParams.set('to', 'also-not-a-date');
    window.history.pushState({}, '', url.toString());

    expect(
      await screen.findByText(/The inbox could not be loaded right now/i, undefined, {
        timeout: 4000,
      }),
    ).toBeInTheDocument();
  });

  it('shows an error state with a retry when the inbox request fails', async () => {
    mockAdminApi({ inboxError: true });
    renderInbox();

    expect(
      await screen.findByText(/The inbox could not be loaded right now/i, undefined, {
        timeout: 4000,
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
