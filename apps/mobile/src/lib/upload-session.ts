// One signal per signed-in session: ending it stops any subtitle upload started under it.
import { createUploadRetry } from './upload-retry.ts';

let controller = new AbortController();
export const uploadSession = {
  signal: () => controller.signal,
  retry: createUploadRetry(),
  end() {
    controller.abort();
    controller = new AbortController();
    this.retry = createUploadRetry();
  },
};
