import { Download, Network, Package } from 'lucide-react';
import { Tabs } from '../ui';

// Installed / Available / Connections tabs
const PluginTabs = ({ activeTab, setActiveTab, installedCount, availableCount }) => (
  <Tabs
    tabs={[
      { id: 'installed', label: `Installed (${installedCount})`, icon: Package },
      { id: 'available', label: `Available (${availableCount})`, icon: Download },
      { id: 'connections', label: 'Connections', icon: Network },
    ]}
    value={activeTab}
    onChange={setActiveTab}
    label="Plugin lists"
    className="mb-4"
  />
);

export default PluginTabs;
