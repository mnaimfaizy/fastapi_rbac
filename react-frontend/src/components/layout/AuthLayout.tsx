import { Outlet } from 'react-router-dom';

import { Meta } from '../common/Meta';
import { BrandMark } from '@/features/auth/components/BrandMark';

const SHIELD_PATH =
  'M12 2.5 19.5 5.5V11c0 4.9-3.2 8.6-7.5 10.2C7.7 19.6 4.5 15.9 4.5 11V5.5Z';

/** Seven rows of six shields, every second row shifted half a column. */
const SHIELDS = Array.from({ length: 42 }, (_, index) => {
  const row = Math.floor(index / 6);
  return { x: (index % 6) * 96 + (row % 2) * 48, y: row * 104 };
});

const ShieldPattern = () => (
  <svg
    aria-hidden="true"
    width="620"
    height="760"
    viewBox="0 0 620 760"
    fill="none"
    stroke="currentColor"
    strokeWidth={0.35}
    strokeOpacity={0.16}
    className="pointer-events-none absolute -right-[60px] -bottom-[80px]"
  >
    {SHIELDS.map(({ x, y }) => (
      <path
        key={`${x}-${y}`}
        transform={`translate(${x} ${y}) scale(3.4)`}
        d={SHIELD_PATH}
      />
    ))}
  </svg>
);

const AuthLayout = () => {
  return (
    <>
      <Meta
        title="Authentication"
        description="Sign in to access the FastAPI RBAC system"
        keywords="login, signup, authentication, RBAC, access control"
      />
      <div className="bg-background text-foreground flex min-h-svh">
        <div className="flex min-h-svh flex-1 flex-col overflow-y-auto px-6 py-12 sm:px-14">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <BrandMark className="text-primary size-[30px]" />
            <span className="text-[17px] font-semibold tracking-tight">
              FastAPI RBAC
            </span>
          </div>
          <div className="flex flex-1 items-center justify-center">
            <div className="w-full max-w-[400px]">
              <Outlet />
            </div>
          </div>
          <div className="text-muted-foreground hidden text-center text-[13px] lg:block">
            FastAPI RBAC
          </div>
        </div>
        <aside className="bg-auth-panel text-auth-panel-foreground relative hidden overflow-hidden lg:flex lg:w-1/2 lg:flex-col lg:justify-between lg:px-14 lg:py-12">
          <ShieldPattern />
          <div className="relative">
            <div className="flex items-center gap-2.5">
              <BrandMark />
              <span className="text-lg font-semibold tracking-tight">
                FastAPI RBAC
              </span>
            </div>
          </div>
          <p className="relative mb-6 max-w-[440px] text-[32px] leading-tight font-semibold tracking-tight">
            Access control you can reason about.
          </p>
        </aside>
      </div>
    </>
  );
};

export default AuthLayout;
