import { Compass, Network, Package } from 'lucide-react';
import { Tabs } from '../ui';

// Installed / Discover / Connections tabs (Discover keeps the id 'available' so a saved tab choice still opens it)
const PluginTabs = ({ activeTab, setActiveTab, installedCount }) => (
  <Tabs
    tabs={[
      { id: 'installed', label: `Installed (${installedCount})`, icon: Package },
      { id: 'available', label: 'Discover', icon: Compass },
      { id: 'connections', label: 'Connections', icon: Network },
    ]}
    value={activeTab}
    onChange={setActiveTab}
    label="Plugin lists"
    className="mb-4"
  />
);

export default PluginTabs;
