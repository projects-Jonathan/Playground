// Jump-to list: [name, latitude, longitude]. Any other spot can be picked on the map.
export const PLACES = {
  "Hong Kong Island": [["Central", 22.2838, 114.1585], ["Wan Chai", 22.2783, 114.1747], ["Causeway Bay", 22.2805, 114.185], ["Kennedy Town", 22.2825, 114.129], ["North Point", 22.291, 114.2005], ["Tai Koo – Quarry Bay", 22.2855, 114.2165], ["Chai Wan", 22.2648, 114.237], ["Aberdeen", 22.2485, 114.155], ["Stanley", 22.2185, 114.212]],
  Kowloon: [["Tsim Sha Tsui", 22.2975, 114.1722], ["West Kowloon – ICC", 22.3035, 114.1602], ["Mong Kok", 22.3193, 114.1694], ["Sham Shui Po", 22.3307, 114.1622], ["Hung Hom", 22.305, 114.187], ["Kowloon City – Kai Tak", 22.326, 114.196], ["Diamond Hill", 22.34, 114.2015], ["Kwun Tong", 22.312, 114.226]],
  "New Territories": [["Tsuen Wan", 22.3715, 114.1135], ["Kwai Chung – container port", 22.352, 114.126], ["Sha Tin", 22.3815, 114.188], ["Ma On Shan", 22.424, 114.231], ["Tai Po", 22.4505, 114.168], ["Fanling – Sheung Shui", 22.4975, 114.133], ["Yuen Long", 22.4445, 114.027], ["Tin Shui Wai", 22.459, 114.002], ["Tuen Mun", 22.3925, 113.9755], ["Tseung Kwan O", 22.3085, 114.2595], ["Sai Kung", 22.3815, 114.2725], ["Lo Wu border", 22.528, 114.1135]],
  "Lantau and islands": [["Tung Chung", 22.2885, 113.9425], ["Airport", 22.31, 113.922], ["Disneyland", 22.3135, 114.043], ["Tai O", 22.254, 113.862], ["Discovery Bay", 22.296, 114.016], ["Mui Wo", 22.265, 113.998], ["Tsing Yi", 22.349, 114.105], ["Cheung Chau", 22.209, 114.029], ["Yung Shue Wan, Lamma", 22.2262, 114.1135]],
};
// WGS84 to HK1980 Grid, good to a few metres here
export const toGrid = (lat, lon) => [836694 + (lon - 114.181) * 102985, 819070 + (lat - 22.3106) * 110740];
