import React from 'react';

export const identityBox = <T,>(x: T): T => x;
export const genericExtends = <T extends object>(x: T): T => x;

export function PanelCard() {
  return <section>Ready</section>;
}
