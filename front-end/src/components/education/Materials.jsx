/* eslint-disable react/prop-types */
import { formatSize } from '../../utils/education';
import { sortFileExplorerEntries } from '../../utils/fileExplorerSorting';
import FileExplorerFileIcon from '../FileExplorerFileIcon';

const OPEN_FOLDERS_UP_TO = 15;

// Asset names are paths inside the Assets folder, such as "Families/Doors/Door.rfa".
const buildTree = (assets) => {
  const root = { children: new Map() };
  assets.forEach((asset) => {
    const path = asset.name.split('/');
    const name = path.pop();
    let folder = root;
    path.forEach((part) => {
      const key = `folder:${part}`;
      if (!folder.children.has(key)) folder.children.set(key, { key, kind: 'folder', name: part, fileCount: 0, children: new Map() });
      folder = folder.children.get(key);
      folder.fileCount += 1;
    });
    folder.children.set(asset.id, { key: asset.id, kind: 'file', name, asset });
  });
  return root;
};

function Entries({ folder, isOpen, onDownload }) {
  return (
    <ul>
      {sortFileExplorerEntries([...folder.children.values()]).map((entry) => (
        <li key={entry.key}>
          {entry.kind === 'folder' ? (
            <details open={isOpen}>
              <summary>
                <FileExplorerFileIcon entry={entry} />
                <strong>{entry.name}</strong>
                <span>{entry.fileCount} {entry.fileCount === 1 ? 'file' : 'files'}</span>
              </summary>
              <Entries folder={entry} isOpen={isOpen} onDownload={onDownload} />
            </details>
          ) : (
            <div className="education-material-file">
              <FileExplorerFileIcon entry={entry} />
              <button type="button" onClick={() => onDownload(entry.asset)}>{entry.name}</button>
              <span>{formatSize(entry.asset.size)}</span>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function Materials({ title, assets, onDownload }) {
  if (!assets.length) return null;
  return (
    <div className="education-materials">
      <h3>{title}</h3>
      <Entries folder={buildTree(assets)} isOpen={assets.length <= OPEN_FOLDERS_UP_TO} onDownload={onDownload} />
    </div>
  );
}

export default Materials;
