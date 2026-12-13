import React from 'react';
import {
  AdminMusicSourcesSection,
  AdminMusicSourcesSectionProps,
} from './AdminMusicSourcesSection';

/**
 * Compatibility wrapper preserving existing imports after consolidating
 * Music Sources and Providers & Cookies into the unified Sources tab.
 */
export const AdminProvidersCookiesSection: React.FC<AdminMusicSourcesSectionProps> = (props) => {
  return <AdminMusicSourcesSection {...props} />;
};
