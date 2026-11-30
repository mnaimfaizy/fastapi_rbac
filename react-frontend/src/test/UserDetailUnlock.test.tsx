import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { toast } from 'sonner';
import { renderWithProviders } from './test-utils';
import UserDetailContent from '../features/users/UserDetailContent';
import userService from '../services/user.service';
import { roleService } from '../services/role.service';
import roleGroupService from '../services/roleGroup.service';
import type { User } from '../models/user';
import {
  ADMIN_ROLE,
  MARCUS,
  ROLE_CATALOG,
  ROLE_GROUPS_RESPONSE,
  USER_ROLE,
  at,
  held,
  viewerState,
  type ViewerKind,
} from './user-pages-test-utils';

vi.mock('../services/user.service');
vi.mock('../services/auth.service', () => ({
  default: { resendVerificationEmail: vi.fn() },
}));
vi.mock('../services/role.service', () => ({
  roleService: { getAllRoles: vi.fn() },
}));
vi.mock('../services/roleGroup.service', () => ({
  default: { getRoleGroups: vi.fn() },
}));
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  }),
}));

const mockUserService = vi.mocked(userService);
const mockRoleService = vi.mocked(roleService);
const mockRoleGroupService = vi.mocked(roleGroupService);

const UNLOCKED: User = {
  ...MARCUS,
  is_locked: false,
  locked_until: null,
  number_of_failed_attempts: 0,
};

async function renderDetail(target: User, viewer: ViewerKind) {
  mockUserService.getUserById.mockResolvedValue(target);
  renderWithProviders(
    at(
      `/dashboard/users/${target.id}`,
      <Routes>
        <Route
          path="/dashboard/users/:userId"
          element={<UserDetailContent />}
        />
      </Routes>
    ),
    { preloadedState: viewerState(viewer) }
  );
  await screen.findByRole('heading', {
    level: 1,
    name: `${target.first_name} ${target.last_name}`,
  });
}

function statusCard() {
  return screen.getByRole('region', { name: 'Account status' });
}

function failedAttempts() {
  return within(statusCard()).getByText('Failed sign-in attempts', {
    selector: 'dt',
  }).nextElementSibling;
}

const unlockButton = () =>
  screen.queryByRole('button', { name: 'Unlock account' });

describe('Unlock account on user detail', () => {
  const user = userEvent.setup();

  beforeEach(() => {
    vi.clearAllMocks();
    mockRoleService.getAllRoles.mockResolvedValue({
      data: ROLE_CATALOG,
      message: 'ok',
      meta: {},
    });
    mockRoleGroupService.getRoleGroups.mockResolvedValue(
      ROLE_GROUPS_RESPONSE as never
    );
  });

  afterEach(() => {
    window.history.pushState({}, '', '/');
  });

  describe.each(['superuser', 'admin', 'manager'] as const)(
    'as %s',
    (viewer) => {
      it('offers Unlock account on a locked user’s status card and says it resets the counter', async () => {
        await renderDetail(MARCUS, viewer);

        const status = statusCard();
        expect(
          within(status).getByRole('button', { name: 'Unlock account' })
        ).toBeInTheDocument();
        expect(
          within(status).getByText(
            'After 5 failed sign-in attempts. Unlocking resets the counter.'
          )
        ).toBeInTheDocument();
      });

      it('offers nothing to unlock on a user who isn’t locked', async () => {
        await renderDetail(UNLOCKED, viewer);

        expect(unlockButton()).not.toBeInTheDocument();
        expect(
          screen.queryByText(/Unlocking resets the counter/)
        ).not.toBeInTheDocument();
      });
    }
  );

  it('hides the button from a plain user, who lacks user.update', async () => {
    await renderDetail(MARCUS, 'user');

    expect(unlockButton()).not.toBeInTheDocument();
  });

  describe('when the locked user is above the viewer', () => {
    it('hides the button on a superuser from a viewer who isn’t one', async () => {
      await renderDetail({ ...MARCUS, is_superuser: true }, 'admin');

      expect(unlockButton()).not.toBeInTheDocument();
    });

    it('lets a superuser unlock a superuser', async () => {
      await renderDetail({ ...MARCUS, is_superuser: true }, 'superuser');

      expect(unlockButton()).toBeInTheDocument();
    });

    it('hides the button from a manager on a user who holds the Admin role', async () => {
      await renderDetail({ ...MARCUS, roles: [held(ADMIN_ROLE)] }, 'manager');

      await waitFor(() => expect(unlockButton()).not.toBeInTheDocument());
    });

    it('offers it to a manager on a user within their permissions', async () => {
      await renderDetail({ ...MARCUS, roles: [held(USER_ROLE)] }, 'manager');

      // Once the catalog has loaded, so the ceiling has been judged.
      await screen.findByText('StandardUser · grants 5 permissions');
      expect(unlockButton()).toBeInTheDocument();
    });
  });

  it('updates the card as soon as the account is unlocked, without a reload', async () => {
    mockUserService.unlockUser.mockResolvedValue(UNLOCKED);
    await renderDetail(MARCUS, 'admin');
    expect(failedAttempts()).toHaveTextContent('5');

    await user.click(screen.getByRole('button', { name: 'Unlock account' }));

    await waitFor(() => expect(unlockButton()).not.toBeInTheDocument());
    expect(mockUserService.unlockUser).toHaveBeenCalledWith('u-marcus');
    expect(failedAttempts()).toHaveTextContent('0');
    expect(screen.queryByText('Locked')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Locked until/)).not.toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith('Account unlocked');
    expect(mockUserService.getUserById).toHaveBeenCalledTimes(1);
  });

  it('shows the error and leaves the card alone when the unlock fails', async () => {
    mockUserService.unlockUser.mockRejectedValue(
      new Error('Only a superuser can change or remove a superuser.')
    );
    await renderDetail(MARCUS, 'admin');

    await user.click(screen.getByRole('button', { name: 'Unlock account' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Only a superuser can change or remove a superuser.'
      )
    );
    expect(
      screen.getByRole('button', { name: 'Unlock account' })
    ).toBeEnabled();
    expect(
      within(statusCard()).getByText('Locked until 15 Nov 2026, 14:32 UTC')
    ).toBeInTheDocument();
    expect(failedAttempts()).toHaveTextContent('5');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('disables the button while the unlock is in flight', async () => {
    mockUserService.unlockUser.mockReturnValue(new Promise<User>(() => {}));
    await renderDetail(MARCUS, 'admin');

    await user.click(screen.getByRole('button', { name: 'Unlock account' }));

    expect(
      screen.getByRole('button', { name: 'Unlock account' })
    ).toBeDisabled();
  });
});
