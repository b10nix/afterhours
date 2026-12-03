import React, { useEffect, useState } from 'react';
import { Disc3, Music } from 'lucide-react';

const YOUTUBE_THUMB_HOSTS = ['i.ytimg.com', 'img.youtube.com', 'i9.ytimg.com'];

export function isYoutubeThumbnailUrl(url?: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return YOUTUBE_THUMB_HOSTS.includes(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export interface CatalogArtworkProps {
  src?: string | null;
  alt: string;
  fallbackKind?: 'album' | 'track' | 'artist';
  fallbackText?: string;
  rejectYoutubeThumbnails?: boolean;
  className?: string;
  imgClassName?: string;
  iconClassName?: string;
  width?: number;
  height?: number;
}

export const CatalogArtwork: React.FC<CatalogArtworkProps> = ({
  src,
  alt,
  fallbackKind = 'album',
  fallbackText,
  rejectYoutubeThumbnails = false,
  className = '',
  imgClassName = 'w-full h-full object-cover',
  iconClassName = 'w-8 h-8',
  width,
  height,
}) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    setFailedSrc(null);
  }, [src]);

  const sanitizedSrc =
    src && (!rejectYoutubeThumbnails || !isYoutubeThumbnailUrl(src)) ? src : null;
  const showImage = Boolean(sanitizedSrc && failedSrc !== sanitizedSrc);

  return (
    <div
      className={`overflow-hidden flex items-center justify-center ${className}`}
      style={{
        backgroundColor: 'var(--bg-elevated)',
        border: '1px solid var(--border-default)',
      }}
    >
      {showImage ? (
        <img
          src={sanitizedSrc!}
          alt={alt}
          width={width}
          height={height}
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(sanitizedSrc)}
          className={imgClassName}
        />
      ) : fallbackKind === 'artist' ? (
        <span
          className="font-bold select-none uppercase"
          style={{ color: 'var(--text-primary)' }}
          aria-label={alt}
        >
          {(fallbackText || alt || '?').slice(0, 1)}
        </span>
      ) : fallbackKind === 'track' ? (
        <Music className={iconClassName} style={{ color: 'var(--accent)' }} />
      ) : (
        <Disc3 className={iconClassName} style={{ color: 'var(--accent)' }} />
      )}
    </div>
  );
};
