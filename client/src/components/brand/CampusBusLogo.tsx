export const CAMPUSBUS_LOGO_SRC = '/brand/campusbus-logo.svg';

export function CampusBusLogo({ size = 36, alt = '' }: { size?: number; alt?: string }) {
  return <img className="cb-logo" src={CAMPUSBUS_LOGO_SRC} width={size} height={size} alt={alt} />;
}

export function BrandedLoading({ children = 'Loading…' }: { children?: string }) {
  return <p className="page-loading cb-branded-loading" role="status"><CampusBusLogo size={28} />{children}</p>;
}
