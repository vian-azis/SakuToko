import { useEffect, useState } from 'react';
import { resolveMediaUrl } from '../../lib/api';
import { cn } from '../../lib/cn';
import { BrandLogo } from './BrandLogo';

export interface StoreLogoProps {
  logoPath?: string | null;
  storeName?: string | null;
  size?: number;
  className?: string;
  roundedClassName?: string;
}

export function StoreLogo({
  logoPath,
  storeName,
  size = 36,
  className,
  roundedClassName = 'rounded-xl',
}: StoreLogoProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const resolvedUrl = resolveMediaUrl(logoPath);

  useEffect(() => {
    setImgFailed(false);
  }, [logoPath, resolvedUrl]);

  if (!resolvedUrl || imgFailed) {
    return <BrandLogo size={size} className={className} />;
  }

  return (
    <div
      style={{ width: size, height: size }}
      className={cn(
        'bg-white border border-[var(--border)] overflow-hidden shrink-0 flex items-center justify-center p-0.5',
        roundedClassName,
        className,
      )}
    >
      <img
        src={resolvedUrl}
        alt={storeName ? `Logo ${storeName}` : 'Logo toko'}
        className="h-full w-full object-contain"
        onError={() => setImgFailed(true)}
      />
    </div>
  );
}
