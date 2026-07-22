// WAOCLAW 自定义

import React from 'react';

const CheckCircleIcon: React.FC<{ className?: string }> = ({ className }) => {
  return (
    <svg className={className} viewBox="0 0 1024 1024" fill="currentColor">
      <path d="M53.312 512a458.688 458.688 0 1 0 917.376 0A458.688 458.688 0 0 0 53.312 512zM749.44 396.416L461.44 670.848a42.56 42.56 0 0 1-57.984 0.64l-112-101.76a42.56 42.56 0 1 1 57.216-63.04L431.36 581.888l259.456-247.04a42.56 42.56 0 1 1 58.688 61.568z" />
    </svg>
  );
};

export default CheckCircleIcon;
