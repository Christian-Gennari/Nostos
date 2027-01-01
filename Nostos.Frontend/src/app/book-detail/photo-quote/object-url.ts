import { DestroyRef, Signal, computed, inject } from '@angular/core';

/** An address for a photo held in memory, let go when the photo changes or the component ends. */
export function objectUrl(photo: () => Blob): Signal<string> {
  let url = '';
  const release = () => url && URL.revokeObjectURL(url);
  inject(DestroyRef).onDestroy(release);
  return computed(() => {
    const blob = photo();
    release();
    return (url = URL.createObjectURL(blob));
  });
}
