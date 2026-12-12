import { Download, Package } from 'lucide-react';
import { Tabs } from '../ui';

// Installed / Available tabs
const PluginTabs = ({ activeTab, setActiveTab, installedCount, availableCount }) => (
  <Tabs
    tabs={[
      { id: 'installed', label: `Installed (${installedCount})`, icon: Package },
      { id: 'available', label: `Available (${availableCount})`, icon: Download },
    ]}
    value={activeTab}
    onChange={setActiveTab}
    label="Plugin lists"
    className="mb-4"
  />
);

export default PluginTabs;
