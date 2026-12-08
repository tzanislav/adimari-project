import { Link } from 'react-router-dom';
import FileServer from './FileServer';

function EducationFiles() {
  return (
    <FileServer
      apiPath="/api/education/files"
      eyebrow="Education"
      title="Course files"
      description="Each folder here is one course or book. When you finish uploading, run Update on the Manage page."
      rootLabel="Courses"
      allowSharing={false}
      headerActions={<Link className="file-server-button" style={{ textDecoration: 'none' }} to="/education/manage">Back to Manage</Link>}
    />
  );
}

export default EducationFiles;
