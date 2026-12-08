/* eslint-disable react/prop-types */
import { useEffect, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { EventBus, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/legacy/web/pdf_viewer.css';
import { educationApi } from '../../utils/education';
import { useProgressSaver } from './useProgressSaver';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const CHUNK_BYTES = 256 * 1024;
const SAVE_DELAY_MS = 2_000;
const RETRY_DELAYS_MS = [1_000, 4_000];
const assetUrl = (folder) => new URL(`${import.meta.env.BASE_URL}pdfjs/${folder}/`, window.location.origin).href;

const wait = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });

// Lets PDF.js ask for only the parts it needs.
class BookTransport extends pdfjs.PDFDataRangeTransport {
  constructor(size, readRange, onError) {
    super(size, null);
    this.readRange = readRange;
    this.onError = onError;
  }

  requestDataRange(begin, end) {
    this.readRange(begin, end)
      .then((data) => this.onDataRange(begin, data))
      .catch(this.onError);
  }
}

async function openBook(itemId, signal, onReadError) {
  const openLink = () => educationApi(`/items/${itemId}/open`);
  const opened = await openLink();
  const { size } = opened;
  let { url } = opened;

  const readRange = async (begin, end, retryDelays = RETRY_DELAYS_MS) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await fetch(url, { headers: { Range: `bytes=${begin}-${end - 1}` }, signal });
        if (response.status !== 206) throw new Error(`The book could not be loaded (${response.status}).`);
        return new Uint8Array(await response.arrayBuffer());
      } catch (error) {
        if (signal.aborted || attempt >= retryDelays.length) throw error;
        await wait(retryDelays[attempt]);
        // The link may have expired.
        ({ url } = await openLink());
      }
    }
  };

  const options = {
    cMapUrl: assetUrl('cmaps'),
    iccUrl: assetUrl('iccs'),
    standardFontDataUrl: assetUrl('standard_fonts'),
    wasmUrl: assetUrl('wasm'),
    useWasm: false, // Blocked by our content security policy; the folder also holds plain JS versions.
  };
  try {
    const firstBytes = await readRange(0, Math.min(size, CHUNK_BYTES), []);
    if (size <= CHUNK_BYTES) return pdfjs.getDocument({ ...options, data: firstBytes });
  } catch (error) {
    if (signal.aborted) throw error;
    // The bucket does not allow partial requests from this browser, so
    // download the whole book instead.
    return pdfjs.getDocument({ ...options, url });
  }
  return pdfjs.getDocument({
    ...options,
    range: new BookTransport(size, readRange, (error) => { if (!signal.aborted) onReadError(error); }),
    rangeChunkSize: CHUNK_BYTES,
    disableAutoFetch: true,
    disableStream: true,
  });
}

const flattenOutline = (entries, depth = 0) => (entries || []).flatMap((entry) => [
  { title: entry.title, dest: entry.dest, depth },
  ...flattenOutline(entry.items, depth + 1),
]).filter((entry) => entry.dest);

// Mount with key={item.id}; the starting page is only read once.
function BookReader({ item, onSaved }) {
  const container = useRef(null);
  const reader = useRef(null);
  const startPage = useRef(item.position || 1);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [pageCount, setPageCount] = useState(0);
  const [outline, setOutline] = useState([]);
  const [showOutline, setShowOutline] = useState(false);
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState('');
  const [matches, setMatches] = useState({ current: 0, total: 0 });
  const [error, setError] = useState('');
  const save = useProgressSaver(item.id, onSaved);

  useEffect(() => {
    const abort = new AbortController();
    const eventBus = new EventBus();
    const linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2 });
    const findController = new PDFFindController({ eventBus, linkService });
    // PDF.js also scrolls the page around the reader, which hides the toolbar.
    findController.scrollMatchIntoView = (match) => {
      const { scrollX, scrollY } = window;
      PDFFindController.prototype.scrollMatchIntoView.call(findController, match);
      window.scrollTo(scrollX, scrollY);
    };
    const viewer = new PDFViewer({ container: container.current, eventBus, linkService, findController });
    linkService.setViewer(viewer);
    reader.current = { eventBus, linkService, viewer };
    let loadingTask = null;
    let saveTimer = null;
    let currentPage = 0;
    let total = 0;

    const saveNow = () => {
      clearTimeout(saveTimer);
      if (currentPage) void save(currentPage, total);
    };
    const showPage = (number) => {
      currentPage = number;
      setPage(number);
      setPageInput(String(number));
    };
    const handleVisibility = () => { if (document.visibilityState === 'hidden') saveNow(); };
    const resizeObserver = new ResizeObserver(() => {
      if (total && viewer.currentScaleValue === 'page-width') viewer.currentScaleValue = 'page-width';
    });

    eventBus.on('pagesinit', () => {
      total = viewer.pagesCount;
      viewer.currentScaleValue = 'page-width';
      const first = Math.min(startPage.current, total);
      viewer.currentPageNumber = first;
      setPageCount(total);
      showPage(first);
      saveNow();
    });
    eventBus.on('pagechanging', ({ pageNumber }) => {
      if (!total) return;
      showPage(pageNumber);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveNow, SAVE_DELAY_MS);
    });
    eventBus.on('updatefindmatchescount', ({ matchesCount }) => setMatches(matchesCount));
    eventBus.on('updatefindcontrolstate', ({ matchesCount }) => setMatches(matchesCount));
    document.addEventListener('visibilitychange', handleVisibility);
    resizeObserver.observe(container.current);

    const fail = (readError) => setError(readError?.message || 'The book could not be loaded.');
    (async () => {
      try {
        loadingTask = await openBook(item.id, abort.signal, fail);
        if (abort.signal.aborted) {
          void loadingTask.destroy();
          return;
        }
        const pdf = await loadingTask.promise;
        if (abort.signal.aborted) return;
        viewer.setDocument(pdf);
        linkService.setDocument(pdf, null);
        const entries = flattenOutline(await pdf.getOutline());
        if (!abort.signal.aborted) setOutline(entries);
      } catch (openError) {
        if (!abort.signal.aborted) fail(openError);
      }
    })();

    return () => {
      saveNow();
      abort.abort();
      resizeObserver.disconnect();
      document.removeEventListener('visibilitychange', handleVisibility);
      viewer.setDocument(null);
      linkService.setDocument(null);
      void loadingTask?.destroy();
    };
  }, [item.id, save]);

  const goToPage = (number) => {
    if (Number.isInteger(number) && number >= 1 && number <= pageCount) reader.current.viewer.currentPageNumber = number;
    else setPageInput(String(page));
  };

  const find = ({ again, findPrevious = false }) => {
    const text = query.trim();
    setSearched(text);
    reader.current.eventBus.dispatch('find', {
      source: reader.current,
      type: again && text === searched ? 'again' : '',
      query: text,
      findPrevious,
      highlightAll: true,
      caseSensitive: false,
      entireWord: false,
      matchDiacritics: false,
    });
  };

  return (
    <div className="education-reader">
      <div className="education-reader-toolbar">
        {outline.length > 0 && (
          <button type="button" aria-expanded={showOutline} onClick={() => setShowOutline((shown) => !shown)}>Contents</button>
        )}
        <form onSubmit={(event) => { event.preventDefault(); goToPage(Number(pageInput)); }}>
          <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => goToPage(page - 1)}>‹</button>
          <input aria-label="Page" inputMode="numeric" value={pageInput} disabled={!pageCount} onChange={(event) => setPageInput(event.target.value)} onBlur={() => goToPage(Number(pageInput))} />
          <span>of {pageCount || '…'}</span>
          <button type="button" aria-label="Next page" disabled={page >= pageCount} onClick={() => goToPage(page + 1)}>›</button>
        </form>
        <div>
          <button type="button" aria-label="Zoom out" disabled={!pageCount} onClick={() => reader.current.viewer.decreaseScale()}>−</button>
          <button type="button" disabled={!pageCount} onClick={() => { reader.current.viewer.currentScaleValue = 'page-width'; }}>Fit</button>
          <button type="button" aria-label="Zoom in" disabled={!pageCount} onClick={() => reader.current.viewer.increaseScale()}>+</button>
        </div>
        <form className="education-reader-find" role="search" onSubmit={(event) => { event.preventDefault(); find({ again: true }); }}>
          <input type="search" aria-label="Find in this book" placeholder="Find in this book" value={query} disabled={!pageCount} onChange={(event) => setQuery(event.target.value)} />
          {searched && (
            <>
              <span role="status">{matches.total ? `${matches.current} of ${matches.total}` : 'No matches'}</span>
              <button type="button" aria-label="Previous match" onClick={() => find({ again: true, findPrevious: true })}>‹</button>
            </>
          )}
          <button type="submit" disabled={!pageCount}>{searched && searched === query.trim() ? 'Next' : 'Find'}</button>
        </form>
      </div>
      <div className="education-reader-body">
        {showOutline && (
          <nav className="education-reader-outline" aria-label="Book contents">
            {outline.map((entry, index) => (
              <button
                key={`${index}-${entry.title}`}
                type="button"
                style={{ paddingLeft: 12 + Math.min(entry.depth, 5) * 14 }}
                onClick={() => void reader.current.linkService.goToDestination(entry.dest)}
              >
                {entry.title}
              </button>
            ))}
          </nav>
        )}
        <div className="education-reader-pages">
          <div ref={container} className="education-reader-scroll" tabIndex="0" role="document" aria-label={item.title}>
            <div className="pdfViewer" />
          </div>
          {!pageCount && !error && <p className="education-reader-message" role="status">Opening book…</p>}
          {error && <p className="education-reader-message" role="alert">{error}</p>}
        </div>
      </div>
    </div>
  );
}

export default BookReader;
