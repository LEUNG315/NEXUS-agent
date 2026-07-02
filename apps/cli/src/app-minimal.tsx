import React from 'react';
import { render, Text, Box } from 'ink';

const App = () => React.createElement(Box, { flexDirection: "column", padding: 1 },
  React.createElement(Text, { color: "green" }, "Hello Nexus")
);

render(React.createElement(App));
