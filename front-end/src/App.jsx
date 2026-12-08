import { Routes, Route, useLocation } from 'react-router-dom';
import Home from './pages/Home'; // Optional component to show a single model
import Projects from './pages/Projects'; // Optional component to show projects
import ManageProjects from './pages/ManageProjects';
import SelectionProjects from './pages/SelectionProjects';
import ProjectForm from './components/ProjectForm';
import ShowProject from './pages/ShowProject'; // Optional component to show a single project
import ShowSelection from './pages/ShowSelection';
import Navbar from './components/Navbar'; // Optional navigation component
import ItemForm from './components/ItemForm'
import Items from './pages/Items';
import { AuthProvider } from './context/AuthContext';
import ProtectedRoute from './components/ProtectedRoute';
import { ActiveSelectionProvider } from './context/selectionContext'; 
import SignUp from './pages/SignUp';
import Footer from './components/Footer';
import TeamStatus from './pages/TeamStatus';
import TeamSummary from './pages/TeamSummary';
import Licenses from './pages/Licenses';
import LogTest from './pages/Other/LogTest';
import StairCalculator from './pages/StairCalculator';
import FileServer from './pages/FileServer';
import PublicFileDownload from './pages/PublicFileDownload';
import FolderExplorer from './pages/FolderExplorer';
import Billing from './pages/Billing';
import Education from './pages/Education';
import EducationCourse from './pages/EducationCourse';
import EducationManage from './pages/EducationManage';
import EducationFiles from './pages/EducationFiles';
import EducationLog from './pages/EducationLog';

import './App.css';

const protectTeamSummary = false;

function AppContent() {
  const location = useLocation();
  const isPublicFileDownload = location.pathname.startsWith('/file-download/');

  return (
    <>
        {!isPublicFileDownload && <Navbar />}
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/file-download/:token" element={<PublicFileDownload />} />
          <Route path="/signup" element={<SignUp />} />
          <Route path="/items" element={<Items />} />
        
          <Route
            path="/items/new"
            element={<ProtectedRoute element={<ItemForm />}/>}
          />
          <Route
            path="/items/edit/:id"
            element={<ProtectedRoute element={<ItemForm />} />}
          />
          <Route
            path="/items/:id"
            element={<ProtectedRoute element={<ItemForm />} />}
          />
          <Route path="/projects" element={<Projects />} />
          <Route path="/projects/manage" element={<ProtectedRoute element={<ManageProjects />} requiredRole="admin" />} />
          <Route
            path="/projects/selection"
            element={<ProtectedRoute element={<SelectionProjects />} />}
          />
          <Route
            path="/projects/stair-calculator"
            element={<ProtectedRoute element={<StairCalculator />} />}
          />
          <Route
            path="/projects/file-server"
            element={<ProtectedRoute element={<FileServer />} />}
          />
          <Route
            path="/projects/folder-explorer"
            element={<ProtectedRoute element={<FolderExplorer />} />}
          />
          <Route
            path="/projects/:id"
            element={<ProtectedRoute element={<ShowProject />} />}
          />
          <Route
            path="/projects/edit/:id"
            element={<ProtectedRoute element={<ProjectForm />} />}
          />
          <Route
            path="/projects/new"
            element={<ProtectedRoute element={<ProjectForm />} />}
          />
          <Route
            path="/selections/:id"
            element={<ProtectedRoute element={<ShowSelection />} />}
          />
          <Route
            path="/team"
            element={<ProtectedRoute element={<TeamStatus />} />}
          />
          <Route
            path="/team/summary"
            element={protectTeamSummary ? <ProtectedRoute element={<TeamSummary />} /> : <TeamSummary />}
          />
          <Route
            path="/licenses"
            element={<ProtectedRoute element={<Licenses />} />}
          />
          <Route
            path="/logtest"
            element={<ProtectedRoute element={<LogTest />} />}
          />
          <Route
            path="/billing"
            element={<ProtectedRoute element={<Billing />} requiredRole="admin" />}
          />
          <Route path="/education" element={<ProtectedRoute element={<Education />} />} />
          <Route path="/education/courses/:id" element={<ProtectedRoute element={<EducationCourse />} />} />
          <Route path="/education/manage" element={<ProtectedRoute element={<EducationManage />} requiredRole="admin" />} />
          <Route path="/education/manage/files" element={<ProtectedRoute element={<EducationFiles />} requiredRole="admin" />} />
          <Route path="/education/manage/log" element={<ProtectedRoute element={<EducationLog />} requiredRole="admin" />} />
        </Routes>
        {!isPublicFileDownload && <Footer />}
    </>
  );
}

function App() {
  return (
    <div>
      <AuthProvider>
      <ActiveSelectionProvider>
        <AppContent />
        </ActiveSelectionProvider>
      </AuthProvider>
    </div>
  );
}

export default App;
