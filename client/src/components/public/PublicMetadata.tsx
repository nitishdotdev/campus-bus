import { useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { publicPath } from '../../lib/publicSite';
import { pageHead } from '../../lib/publicMetadata';

export function PublicMetadata() {
  const { pathname } = useLocation();

  useLayoutEffect(() => {
    // These fragments use fixed site metadata. No user or URL text enters the HTML.
    const template = document.createElement('template');
    template.innerHTML = pageHead(publicPath(pathname));
    document.head.querySelectorAll('[data-campusbus-meta]').forEach((node) => node.remove());
    document.head.append(template.content);
  }, [pathname]);

  return null;
}
