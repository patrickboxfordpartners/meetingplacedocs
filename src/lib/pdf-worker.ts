import { executePdfTask, type PdfTask } from './pdf-task';

self.onmessage = async (event: MessageEvent<PdfTask>) => {
  try {
    const result = await executePdfTask(event.data);
    self.postMessage({ result }, { transfer: [result.bytes.buffer as ArrayBuffer] });
  } catch (error) {
    self.postMessage({ error: (error as Error)?.message ?? 'PDF processing failed.' });
  }
};
